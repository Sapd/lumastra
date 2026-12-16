// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Language report for full admins: which playable titles lack a wanted audio
 * language, or a subtitle (embedded or sidecar) in a wanted subtitle language.
 *
 * Rules.
 * - Wanted languages per title: the title's own wish (CAP-12) replaces the
 *   server default (CAP-10) per axis; `original` becomes the title's
 *   original-language metadata. A title with no wanted language on an axis is
 *   not judged on that axis. A wanted `original` with an unknown original
 *   language is reported as such (kind "unchecked"), not as "wants nothing".
 * - Language tags are normalised with `normalizeLanguage`; unknown tags never
 *   satisfy anything. A wanted code without a region (`pt`) is also satisfied by
 *   a regional tag (`pt-br`).
 * - A movie is one unit. A series has one unit per active episode with a file
 *   (specials left out) plus one for files linked to the series row. A language
 *   is missing from a series when ANY unit lacks it; the row says how many units
 *   and names up to 5 episodes.
 * - Certainty. A unit is MISSING a language only when every file of the unit is
 *   probed and no counted track of that kind is untagged (null/und/mul stream or
 *   sidecar) and, for audio, a counted audio stream exists at all. Otherwise it
 *   is "not checked yet", with the reason. (A probed file with no subtitle
 *   stream is a normal "no subtitles" case, so that rule is audio only.)
 * - Counted tracks: audio without audio-description and commentary; subtitles
 *   without forced-only tracks. See library-language-report.queries.ts.
 * - Every wanted language no unit carries is listed; `missingPreferred` is set
 *   when the FIRST wanted audio language is among them.
 *
 * Cost. One statement reads the whole library (grouped by identical probe
 * picture), one batched `unnest` statement reads the wishes of the titles that
 * have a TMDB id. The evaluated list is kept for 60 s (shared in-flight
 * computation); filters and pages slice it. Radarr/Sonarr are only read, for the
 * "Open in" links of the requested page, under their own short deadline: a slow
 * service yields rows without links, never a slow report.
 */

import { config } from '$lib/server/config.js';
import { getDb } from '$lib/server/database/connection.js';
import {
    getLibraryLanguageGroups,
    type LibraryLanguageGroup,
} from '$lib/server/database/queries/library-language-report.queries.js';
import {
    getLanguageWishes,
    originalLanguageUnresolved,
    resolveEffectiveAudio,
    resolveEffectiveSubtitles,
    wishMapKey,
    type LanguageWish,
} from '$lib/server/services/arr-language-wish.service.js';
import { fetchArrList } from '$lib/server/services/arr-service-lists.js';
import { radarrClient, sonarrClient } from '$lib/server/sonarr.js';
import { safeHttpBase } from '$lib/shared/safe-http-base.js';
import { encodePathSegment, isSafePathSegment } from '$lib/server/utils/upstream-path.js';
import { isUnknownLanguage, normalizeLanguage } from '$lib/shared/language-codes.js';
import { Logger } from '$lib/server/utils/logger.js';
import type {
    LanguageAxis,
    LanguageReportKind,
    LanguageReportResponse,
    LanguageReportRow,
    LanguageReportType,
} from '$lib/schemas/admin-language-report.js';

const logger = Logger.for('ArrAdminLanguageReport');

/** The evaluated library is reused this long. */
export const LANGUAGE_REPORT_CACHE_TTL_MS = 60_000;
/** `refresh=1` recomputes at most this often (shared by all admins). */
export const LANGUAGE_REPORT_REFRESH_MIN_INTERVAL_MS = 30_000;
/** Radarr/Sonarr lists used for links are reused this long. */
export const LANGUAGE_LINK_CACHE_TTL_MS = 3 * 60_000;
/** A failed list is not asked again for this long. */
export const LANGUAGE_LINK_NEGATIVE_TTL_MS = 60_000;
/** A page waits at most this long for the link lists; rows then come without links. */
export const LANGUAGE_LINK_WAIT_MS = 1_500;
/** The list fetch itself gives up after this long (it keeps filling the cache meanwhile). */
export const LANGUAGE_LINK_FETCH_DEADLINE_MS = 15_000;

export interface Resolvers {
    audio: (wish: LanguageWish | null, originalLanguage: string | null) => string[];
    originalUnknown?: (wish: LanguageWish | null, originalLanguage: string | null) => boolean;
    subtitles: (wish: LanguageWish | null) => string[];
}

const defaultResolvers: Resolvers = {
    audio: (wish, original) => resolveEffectiveAudio(wish, original),
    originalUnknown: (wish, original) => originalLanguageUnresolved(wish, original),
    subtitles: (wish) => resolveEffectiveSubtitles(wish),
};

/** Does a set of normalised tags satisfy a wanted code (`pt` is met by `pt-br`)? */
function covers(have: ReadonlySet<string>, wanted: string): boolean {
    if (have.has(wanted)) return true;
    if (wanted.includes('-')) return false;
    for (const tag of have) if (tag.split('-')[0] === wanted) return true;
    return false;
}

function normalizedTags(raw: readonly string[]): Set<string> {
    const out = new Set<string>();
    for (const tag of raw) {
        const code = normalizeLanguage(tag);
        if (code && !isUnknownLanguage(code)) out.add(code);
    }
    return out;
}

type Reason = LanguageAxis['uncheckedReasons'][number];
const EPISODE_LABELS = 5;

function evaluateAxis(
    groups: readonly LibraryLanguageGroup[],
    axis: 'audio' | 'subtitles',
    wanted: string[],
    fromWish: boolean,
    isSeries: boolean,
    originalUnknown = false,
): LanguageAxis | null {
    if (wanted.length === 0 && !originalUnknown) return null;
    const missingUnits = new Map<string, number>(wanted.map((l) => [l, 0]));
    const missingLabels = new Map<string, string[]>(wanted.map((l) => [l, []]));
    const reasons = new Set<Reason>();
    let totalUnits = 0;
    let uncheckedUnits = 0;
    for (const group of groups) {
        totalUnits += group.units;
        const have = normalizedTags(axis === 'audio' ? group.audio : group.subtitles);
        const lacking = wanted.filter((l) => !covers(have, l));
        if (lacking.length === 0) continue;
        // Missing only with certainty; otherwise "not checked yet", with the reason.
        let reason: Reason | null = null;
        if (!group.allProbed) reason = 'unprobed';
        else if (axis === 'audio' ? group.anyUntaggedAudio : group.anyUntaggedSubtitles) {
            reason = 'untagged';
        } else if (axis === 'audio' && !group.anyAudioStream) reason = 'no_audio_stream';
        if (reason) {
            uncheckedUnits += group.units;
            reasons.add(reason);
            continue;
        }
        for (const l of lacking) {
            missingUnits.set(l, (missingUnits.get(l) ?? 0) + group.units);
            missingLabels.get(l)!.push(...group.labels);
        }
    }
    const missing = wanted
        .filter((l) => (missingUnits.get(l) ?? 0) > 0)
        .map((language) => ({
            language,
            units: isSeries ? (missingUnits.get(language) ?? 0) : null,
            episodes: isSeries
                ? [...missingLabels.get(language)!].sort().slice(0, EPISODE_LABELS)
                : [],
        }));
    return {
        wanted,
        fromWish,
        uncheckedReasons: [...reasons],
        originalUnknown,
        status: missing.length > 0 ? 'missing' : uncheckedUnits > 0 ? 'unchecked' : 'ok',
        missing,
        totalUnits,
        uncheckedUnits,
    };
}

export interface EvaluatedTitle {
    row: Omit<LanguageReportRow, 'serviceLink'>;
    tvdbId: number | null;
}

/** Pure: judge every title in the groups against its effective wanted languages. */
export function evaluateLanguageGaps(
    groups: readonly LibraryLanguageGroup[],
    wishes: ReadonlyMap<string, LanguageWish>,
    resolvers: Resolvers = defaultResolvers,
): EvaluatedTitle[] {
    const byTitle = new Map<string, LibraryLanguageGroup[]>();
    for (const g of groups) {
        const list = byTitle.get(g.titleId);
        if (list) list.push(g);
        else byTitle.set(g.titleId, [g]);
    }
    const out: EvaluatedTitle[] = [];
    for (const list of byTitle.values()) {
        const first = list[0];
        const isSeries = first.mediaType === 'tv';
        const wish =
            first.tmdbId !== null
                ? (wishes.get(wishMapKey({ mediaType: first.mediaType, tmdbId: first.tmdbId })) ??
                  null)
                : null;
        const audio = evaluateAxis(
            list,
            'audio',
            resolvers.audio(wish, first.originalLanguage),
            (wish?.audio.length ?? 0) > 0,
            isSeries,
            resolvers.originalUnknown?.(wish, first.originalLanguage) ?? false,
        );
        const subtitles = evaluateAxis(
            list,
            'subtitles',
            resolvers.subtitles(wish),
            (wish?.subtitles.length ?? 0) > 0,
            isSeries,
        );
        if (!audio && !subtitles) continue;
        out.push({
            tvdbId: first.tvdbId,
            row: {
                titleId: first.titleId,
                mediaType: first.mediaType,
                title: first.title,
                year: first.year,
                tmdbId: first.tmdbId,
                audio,
                subtitles,
                missingPreferred:
                    audio?.status === 'missing' &&
                    audio.missing.some((m) => m.language === audio.wanted[0]),
            },
        });
    }
    return out;
}

function isUnchecked(row: EvaluatedTitle['row']): boolean {
    return (
        (row.audio?.uncheckedUnits ?? 0) > 0 ||
        (row.subtitles?.uncheckedUnits ?? 0) > 0 ||
        row.audio?.originalUnknown === true
    );
}

function hasGap(row: EvaluatedTitle['row'], kind: LanguageReportKind): boolean {
    if (kind === 'unchecked') return isUnchecked(row);
    const audio = row.audio?.status === 'missing';
    const subtitles = row.subtitles?.status === 'missing';
    return kind === 'audio' ? audio : kind === 'subtitles' ? subtitles : audio || subtitles;
}

const collator = new Intl.Collator('en');

/** Order of the list. "Preferred audio missing" first only when audio is part of the filter. */
export function sortRows(items: EvaluatedTitle[], kind: LanguageReportKind): EvaluatedTitle[] {
    const preferredFirst = kind === 'audio' || kind === 'both';
    return [...items].sort(
        (a, b) =>
            (preferredFirst ? Number(b.row.missingPreferred) - Number(a.row.missingPreferred) : 0) ||
            collator.compare(a.row.title, b.row.title) ||
            (a.row.titleId < b.row.titleId ? -1 : a.row.titleId > b.row.titleId ? 1 : 0),
    );
}

// ---------------------------------------------------------------------------
// "Open in Radarr/Sonarr" links (read-only, cached lists)
// ---------------------------------------------------------------------------

interface LinkIndex {
    expiresAt: number;
    /** titleSlug by TMDB id / TVDB id; empty and short-lived after a failed fetch. */
    byTmdb: Map<number, string>;
    byTvdb: Map<number, string>;
    failed: boolean;
}

const linkCache = new Map<'radarr' | 'sonarr', LinkIndex>();
const linkInflight = new Map<'radarr' | 'sonarr', Promise<LinkIndex | null>>();

export function _resetLanguageLinkCache(): void {
    linkCache.clear();
    linkInflight.clear();
}

function positiveInt(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

async function fetchLinkIndex(service: 'radarr' | 'sonarr'): Promise<LinkIndex | null> {
    const client = service === 'radarr' ? radarrClient : sonarrClient;
    if (!client.isConfigured()) return null;
    const fetched = await fetchArrList(
        service,
        client,
        service === 'radarr' ? '/api/v3/movie' : '/api/v3/series',
        LANGUAGE_LINK_FETCH_DEADLINE_MS,
    );
    const index: LinkIndex = {
        expiresAt: Date.now() + (fetched.ok ? LANGUAGE_LINK_CACHE_TTL_MS : LANGUAGE_LINK_NEGATIVE_TTL_MS),
        byTmdb: new Map(),
        byTvdb: new Map(),
        failed: !fetched.ok,
    };
    if (fetched.ok) {
        for (const raw of fetched.list) {
            if (typeof raw !== 'object' || raw === null) continue;
            const r = raw as Record<string, unknown>;
            const tmdb = positiveInt(r.tmdbId);
            const tvdb = positiveInt(r.tvdbId);
            // Radarr routes by titleSlug (the TMDB id for current versions); fall back to it.
            const slug =
                typeof r.titleSlug === 'string' && r.titleSlug.trim() !== ''
                    ? r.titleSlug
                    : service === 'radarr' && tmdb !== null
                      ? String(tmdb)
                      : null;
            if (!slug || !isSafePathSegment(slug)) continue;
            if (tmdb !== null) index.byTmdb.set(tmdb, slug);
            if (tvdb !== null) index.byTvdb.set(tvdb, slug);
        }
    }
    linkCache.set(service, index);
    return index.failed ? null : index;
}

/** The index when fresh; else one shared in-flight fetch, waited for at most LANGUAGE_LINK_WAIT_MS. */
async function getLinkIndex(service: 'radarr' | 'sonarr'): Promise<LinkIndex | null> {
    const cached = linkCache.get(service);
    if (cached && cached.expiresAt > Date.now()) return cached.failed ? null : cached;
    let inflight = linkInflight.get(service);
    if (!inflight) {
        inflight = fetchLinkIndex(service)
            .catch(() => null)
            .finally(() => linkInflight.delete(service));
        linkInflight.set(service, inflight);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), LANGUAGE_LINK_WAIT_MS);
    });
    try {
        return await Promise.race([inflight, wait]);
    } finally {
        clearTimeout(timer);
    }
}

/** Build the links of one page of rows. Never throws; a row without a known title has no link. */
export async function attachServiceLinks(items: EvaluatedTitle[]): Promise<LanguageReportRow[]> {
    const radarrBase = safeHttpBase(config.RADARR_EXTERNAL_URL);
    const sonarrBase = safeHttpBase(config.SONARR_EXTERNAL_URL);
    const needRadarr = !!radarrBase && items.some((i) => i.row.mediaType === 'movie');
    const needSonarr = !!sonarrBase && items.some((i) => i.row.mediaType === 'tv');
    const [radarr, sonarr] = await Promise.all([
        needRadarr ? getLinkIndex('radarr') : null,
        needSonarr ? getLinkIndex('sonarr') : null,
    ]);
    return items.map(({ row, tvdbId }) => {
        let serviceLink: LanguageReportRow['serviceLink'] = null;
        if (row.mediaType === 'movie' && radarrBase && radarr && row.tmdbId !== null) {
            const slug = radarr.byTmdb.get(row.tmdbId);
            if (slug) {
                serviceLink = {
                    service: 'radarr',
                    url: `${radarrBase}/movie/${encodePathSegment(slug)}`,
                };
            }
        } else if (row.mediaType === 'tv' && sonarrBase && sonarr) {
            const slug =
                (tvdbId !== null ? sonarr.byTvdb.get(tvdbId) : undefined) ??
                (row.tmdbId !== null ? sonarr.byTmdb.get(row.tmdbId) : undefined);
            if (slug) {
                serviceLink = {
                    service: 'sonarr',
                    url: `${sonarrBase}/series/${encodePathSegment(slug)}`,
                };
            }
        }
        return { ...row, serviceLink };
    });
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export interface LanguageReportQuery {
    kind: LanguageReportKind;
    type: LanguageReportType;
    offset: number;
    limit: number;
    /** Recompute although a cached list exists (at most once per 30 s for everyone). */
    force?: boolean;
}

interface Computed {
    at: number;
    key: string;
    generatedAt: string;
    items: EvaluatedTitle[];
}

let cache: Computed | null = null;
let inflight: Promise<Computed> | null = null;
let lastForcedAt = 0;

export function _resetLanguageReportCache(): void {
    cache = null;
    inflight = null;
    lastForcedAt = 0;
}

/** Wanted languages shape the result, so a settings change must not be served from the cache. */
const configKey = (): string =>
    JSON.stringify([config.WANTED_AUDIO_LANGUAGES, config.WANTED_SUBTITLE_LANGUAGES]);

async function compute(key: string): Promise<Computed> {
    const sql = getDb();
    if (!sql) throw new Error('no database');
    const groups = await getLibraryLanguageGroups(sql);
    const wishes = await getLanguageWishes(
        sql,
        groups.flatMap((g) =>
            g.tmdbId !== null ? [{ mediaType: g.mediaType, tmdbId: g.tmdbId }] : [],
        ),
    );
    return {
        at: Date.now(),
        key,
        generatedAt: new Date().toISOString(),
        items: evaluateLanguageGaps(groups, wishes),
    };
}

function getEvaluated(force: boolean): Promise<Computed> {
    const now = Date.now();
    const key = configKey();
    if (cache && cache.key === key && now - cache.at < LANGUAGE_REPORT_CACHE_TTL_MS) {
        const mayForce = force && now - lastForcedAt >= LANGUAGE_REPORT_REFRESH_MIN_INTERVAL_MS;
        if (!mayForce) return Promise.resolve(cache);
    }
    if (inflight) return inflight;
    if (force) lastForcedAt = now;
    const mine: Promise<Computed> = compute(key)
        .then((value) => {
            cache = value;
            return value;
        })
        .finally(() => {
            if (inflight === mine) inflight = null;
        });
    inflight = mine;
    return mine;
}

export async function loadLanguageReport(
    query: LanguageReportQuery,
): Promise<LanguageReportResponse> {
    const computed = await getEvaluated(query.force === true);
    // Counters describe the type-filtered library, not the whole of it.
    const scoped = computed.items.filter(
        (e) => query.type === 'all' || e.row.mediaType === query.type,
    );
    const matching = sortRows(
        scoped.filter((e) => hasGap(e.row, query.kind)),
        query.kind,
    );
    const page = matching.slice(query.offset, query.offset + query.limit);
    let rows: LanguageReportRow[];
    try {
        rows = await attachServiceLinks(page);
    } catch (error) {
        logger.warn('service links failed', {
            error: error instanceof Error ? error.name : 'unknown',
        });
        rows = page.map(({ row }) => ({ ...row, serviceLink: null }));
    }
    return {
        generatedAt: computed.generatedAt,
        total: matching.length,
        offset: query.offset,
        limit: query.limit,
        rows,
        titlesChecked: scoped.filter(
            (e) => (e.row.audio?.wanted.length ?? 0) + (e.row.subtitles?.wanted.length ?? 0) > 0,
        ).length,
        titlesNotCheckedYet: scoped.filter(
            (e) => (e.row.audio?.uncheckedUnits ?? 0) + (e.row.subtitles?.uncheckedUnits ?? 0) > 0,
        ).length,
        titlesOriginalUnknown: scoped.filter((e) => e.row.audio?.originalUnknown === true).length,
    };
}

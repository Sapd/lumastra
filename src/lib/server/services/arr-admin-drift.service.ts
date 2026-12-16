// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Read-only library drift report for full admins: where Lumastra's library and
 * Radarr/Sonarr disagree.
 *
 * Matching. A Radarr movie is looked up in Lumastra by TMDB id, then (when that
 * misses) by IMDb id. A Sonarr series by TVDB id, then TMDB id, then IMDb id.
 * One batched query per provider, each only for the titles still unmatched.
 * Titles a service does not list at all are not drift.
 *
 * Rules:
 * - missingInLumastra (list A): the service says there is a file (Radarr
 *   `hasFile`, Sonarr `episodeFileCount > 0`) but no id matches a playable
 *   Lumastra title.
 * - missingInArr (list B): Lumastra plays the title but the service lists it
 *   without a file. A series: Sonarr counts 0 episodes with a file, or fewer
 *   than Lumastra by more than {@link SERIES_SLACK} episode (timing slack).
 * - Records that cannot be compared (not an object, no usable id, no file
 *   statistics, wrong field types) are skipped and counted, never fatal.
 *
 * Units. Sonarr's per-season `EpisodeFileCount` is
 * `SUM(CASE WHEN "EpisodeFileId" > 0 THEN 1 ELSE 0 END)`
 * (Sonarr SeriesStatisticsRepository.cs:83), i.e. EPISODES that have a file,
 * the same unit as Lumastra's episode rows. The series-level number adds ALL
 * seasons including season 0 (SeriesStatisticsService.cs:67), while Lumastra's
 * count leaves out specials. So Sonarr's count is summed from the `seasons[]`
 * array over seasonNumber > 0; the series-level `statistics.episodeFileCount` is
 * used only when `seasons[]` carries no statistics.
 *
 * A library item can match one title through two providers (for example a tvdb
 * row on one item and a tmdb row on a duplicate). Lumastra keeps a series split
 * across several roots as ONE item, so such duplicates describe the same
 * episodes: the larger count wins, counts are never summed.
 *
 * Failure handling: each service fails alone. A fetch failure is `unreachable`
 * (network, timeout, 5xx) or `rejected_key` (401/403). A library read failure is
 * `library_error` for that service. The overall endpoint therefore still
 * answers 200 with per-service statuses. The deadline covers only the upstream
 * fetch; a slow database is not "unreachable".
 *
 * Only GET calls go to Radarr/Sonarr; nothing is written anywhere.
 */

import { config } from '$lib/server/config.js';
import {
    ArrApiError,
    radarrClient,
    sonarrClient,
    type RadarrMovie,
    type SonarrSeries,
} from '$lib/server/sonarr.js';
import { getDb } from '$lib/server/database/connection.js';
import { getPlayableByProviderId } from '$lib/server/database/queries/availability.queries.js';
import { safeHttpBase } from '$lib/shared/safe-http-base.js';
import { encodePathSegment, isSafePathSegment } from '$lib/server/utils/upstream-path.js';
import { Logger } from '$lib/server/utils/logger.js';
import type {
    ArrDriftItem,
    ArrDriftResponse,
    ArrDriftServiceReport,
} from '$lib/schemas/admin-arr-drift.js';

const logger = Logger.for('ArrAdminDrift');

/** Deadline for one upstream list fetch; a slower service is reported unreachable. */
export const ARR_DRIFT_DEADLINE_MS = 15_000;
/** A computed report is reused for this long, counted from when it finished. */
export const ARR_DRIFT_CACHE_TTL_MS = 3 * 60_000;
/** A forced refresh may recompute at most this often (shared by all admins). */
export const ARR_DRIFT_REFRESH_MIN_INTERVAL_MS = 30_000;
/** Rows returned per list; the full size is reported next to it. */
export const ARR_DRIFT_LIST_LIMIT = 500;
/** A series is on list B when Sonarr counts none, or more than this many episodes fewer than Lumastra. */
export const SERIES_SLACK = 1;

/** The library database could not be read. Handled per service, never thrown out of the report. */
export class ArrDriftLibraryError extends Error {}

type Service = 'radarr' | 'sonarr';
type Status = ArrDriftServiceReport['status'];

function emptyReport(service: Service, status: Status, skipped = 0): ArrDriftServiceReport {
    return {
        service,
        status,
        total: 0,
        skipped,
        missingInLumastra: [],
        missingInArr: [],
        missingInLumastraCount: 0,
        missingInArrCount: 0,
    };
}

function positiveInt(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function nonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function imdbId(value: unknown): string | null {
    return typeof value === 'string' && /^tt\d+$/.test(value) ? value : null;
}

function cut(items: ArrDriftItem[]): ArrDriftItem[] {
    return items
        .sort((a, b) => a.title.localeCompare(b.title) || a.arrId - b.arrId)
        .slice(0, ARR_DRIFT_LIST_LIMIT);
}

// ---------------------------------------------------------------------------
// Upstream fetch
// ---------------------------------------------------------------------------

type Fetched =
    { ok: true; list: unknown[] } | { ok: false; status: 'unreachable' | 'rejected_key' };

async function fetchList(
    service: Service,
    client: { getOrThrow: <T>(path: string) => Promise<T> },
    path: string,
): Promise<Fetched> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'deadline'>((resolve) => {
        timer = setTimeout(() => resolve('deadline'), ARR_DRIFT_DEADLINE_MS);
    });
    try {
        const outcome = await Promise.race([client.getOrThrow<unknown>(path), deadline]);
        if (outcome === 'deadline') {
            logger.warn('drift fetch timed out', { service, deadlineMs: ARR_DRIFT_DEADLINE_MS });
            return { ok: false, status: 'unreachable' };
        }
        if (!Array.isArray(outcome)) {
            logger.warn('drift fetch returned a non-list answer', { service });
            return { ok: false, status: 'unreachable' };
        }
        return { ok: true, list: outcome };
    } catch (error) {
        const httpStatus = error instanceof ArrApiError ? error.status : null;
        // Message and status only; never the request URL or headers.
        logger.warn('drift fetch failed', {
            service,
            httpStatus,
            error: error instanceof Error ? error.name : 'unknown',
        });
        return {
            ok: false,
            status: httpStatus === 401 || httpStatus === 403 ? 'rejected_key' : 'unreachable',
        };
    } finally {
        clearTimeout(timer);
    }
}

// ---------------------------------------------------------------------------
// Library lookup
// ---------------------------------------------------------------------------

interface Candidate {
    keys: Array<{ provider: 'tmdb' | 'tvdb' | 'imdb'; id: string }>;
}

/**
 * Playable episode count per candidate index (0 for a playable movie), absent when
 * no id matches. Queries one provider at a time, only for candidates still unmatched.
 */
async function matchLibrary(
    mediaType: 'movie' | 'tv',
    candidates: Candidate[],
): Promise<Map<number, number>> {
    const matched = new Map<number, number>();
    if (candidates.length === 0) return matched;
    const sql = getDb();
    if (!sql) throw new ArrDriftLibraryError('no database');
    try {
        for (const provider of ['tvdb', 'tmdb', 'imdb'] as const) {
            const pending: Array<{ index: number; id: string }> = [];
            candidates.forEach((c, index) => {
                if (matched.has(index)) return;
                const key = c.keys.find((k) => k.provider === provider);
                if (key) pending.push({ index, id: key.id });
            });
            if (pending.length === 0) continue;
            const playable = await getPlayableByProviderId(
                sql,
                provider,
                mediaType,
                pending.map((p) => p.id),
            );
            for (const p of pending) {
                const count = playable.get(p.id);
                if (count !== undefined) matched.set(p.index, count);
            }
        }
    } catch (error) {
        logger.warn('drift library lookup failed', {
            error: error instanceof Error ? error.name : 'unknown',
        });
        throw new ArrDriftLibraryError('library lookup failed');
    }
    return matched;
}

// ---------------------------------------------------------------------------
// Radarr
// ---------------------------------------------------------------------------

interface ParsedMovie {
    arrId: number;
    title: string;
    year: number | null;
    tmdbId: number | null;
    slug: string | null;
    hasFile: boolean;
    keys: Candidate['keys'];
}

function parseMovie(raw: unknown): ParsedMovie | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const m = raw as Partial<RadarrMovie>;
    const arrId = positiveInt(m.id);
    const title = nonEmptyString(m.title);
    const tmdb = positiveInt(m.tmdbId);
    const imdb = imdbId(m.imdbId);
    if (arrId === null || title === null || typeof m.hasFile !== 'boolean') return null;
    if (tmdb === null && imdb === null) return null;
    const keys: Candidate['keys'] = [];
    if (tmdb !== null) keys.push({ provider: 'tmdb', id: String(tmdb) });
    if (imdb !== null) keys.push({ provider: 'imdb', id: imdb });
    return {
        arrId,
        title,
        year: positiveInt(m.year),
        tmdbId: tmdb,
        slug: nonEmptyString(m.titleSlug),
        hasFile: m.hasFile,
        keys,
    };
}

async function radarrReport(): Promise<ArrDriftServiceReport> {
    if (!radarrClient.isConfigured()) return emptyReport('radarr', 'not_configured');
    const fetched = await fetchList('radarr', radarrClient, '/api/v3/movie');
    if (!fetched.ok) return emptyReport('radarr', fetched.status);

    const movies = fetched.list.map(parseMovie);
    const parsed = movies.filter((m): m is ParsedMovie => m !== null);
    const skipped = movies.length - parsed.length;

    let matched: Map<number, number>;
    try {
        matched = await matchLibrary('movie', parsed);
    } catch {
        return emptyReport('radarr', 'library_error', skipped);
    }
    const base = safeHttpBase(config.RADARR_EXTERNAL_URL);

    // The Radarr UI routes by titleSlug; fall back to the TMDB id.
    const toItem = (m: ParsedMovie): ArrDriftItem => {
        const segment = m.slug && isSafePathSegment(m.slug) ? m.slug : m.tmdbId;
        return {
            arrId: m.arrId,
            title: m.title,
            year: m.year,
            tmdbId: m.tmdbId,
            tvdbId: null,
            arrEpisodeFiles: null,
            libraryEpisodeFiles: null,
            link: base && segment !== null ? `${base}/movie/${encodePathSegment(segment)}` : null,
        };
    };

    const missingInLumastra: ArrDriftItem[] = [];
    const missingInArr: ArrDriftItem[] = [];
    parsed.forEach((m, index) => {
        const owned = matched.has(index);
        if (m.hasFile && !owned) missingInLumastra.push(toItem(m));
        else if (!m.hasFile && owned) missingInArr.push(toItem(m));
    });
    return {
        service: 'radarr',
        status: 'ok',
        total: fetched.list.length,
        skipped,
        missingInLumastraCount: missingInLumastra.length,
        missingInArrCount: missingInArr.length,
        missingInLumastra: cut(missingInLumastra),
        missingInArr: cut(missingInArr),
    };
}

// ---------------------------------------------------------------------------
// Sonarr
// ---------------------------------------------------------------------------

interface ParsedSeries {
    arrId: number;
    title: string;
    year: number | null;
    tvdbId: number | null;
    tmdbId: number | null;
    slug: string | null;
    arrFiles: number;
    keys: Candidate['keys'];
}

/**
 * Episodes with a file outside season 0, or null when Sonarr gave no numbers.
 * Sums `seasons[]` (seasonNumber > 0) when any season carries statistics;
 * otherwise falls back to the series-level count.
 */
function regularEpisodeFiles(s: Partial<SonarrSeries>): number | null {
    const valid = (n: unknown): n is number =>
        typeof n === 'number' && Number.isFinite(n) && n >= 0;
    if (Array.isArray(s.seasons)) {
        const withStats = s.seasons.filter(
            (season) =>
                typeof season === 'object' &&
                season !== null &&
                valid(season.statistics?.episodeFileCount),
        );
        if (withStats.length > 0) {
            return withStats
                .filter(
                    (season) => typeof season.seasonNumber === 'number' && season.seasonNumber > 0,
                )
                .reduce((sum, season) => sum + (season.statistics?.episodeFileCount ?? 0), 0);
        }
    }
    const total = s.statistics?.episodeFileCount;
    return valid(total) ? total : null;
}

function parseSeries(raw: unknown): ParsedSeries | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const s = raw as Partial<SonarrSeries>;
    const arrId = positiveInt(s.id);
    const title = nonEmptyString(s.title);
    const files = regularEpisodeFiles(s);
    if (arrId === null || title === null || files === null) return null;
    const tvdb = positiveInt(s.tvdbId);
    const tmdb = positiveInt(s.tmdbId);
    const imdb = imdbId(s.imdbId);
    const keys: Candidate['keys'] = [];
    if (tvdb !== null) keys.push({ provider: 'tvdb', id: String(tvdb) });
    if (tmdb !== null) keys.push({ provider: 'tmdb', id: String(tmdb) });
    if (imdb !== null) keys.push({ provider: 'imdb', id: imdb });
    if (keys.length === 0) return null;
    return {
        arrId,
        title,
        year: positiveInt(s.year),
        tvdbId: tvdb,
        tmdbId: tmdb,
        slug: nonEmptyString(s.titleSlug),
        arrFiles: Math.trunc(files),
        keys,
    };
}

/** True when Sonarr counts no episodes with a file, or more than the slack fewer than Lumastra. */
export function seriesIsBehind(arrFiles: number, libraryEpisodes: number): boolean {
    return arrFiles === 0 || libraryEpisodes - arrFiles > SERIES_SLACK;
}

async function sonarrReport(): Promise<ArrDriftServiceReport> {
    if (!sonarrClient.isConfigured()) return emptyReport('sonarr', 'not_configured');
    const fetched = await fetchList('sonarr', sonarrClient, '/api/v3/series');
    if (!fetched.ok) return emptyReport('sonarr', fetched.status);

    const rows = fetched.list.map(parseSeries);
    const parsed = rows.filter((s): s is ParsedSeries => s !== null);
    const skipped = rows.length - parsed.length;

    let matched: Map<number, number>;
    try {
        matched = await matchLibrary('tv', parsed);
    } catch {
        return emptyReport('sonarr', 'library_error', skipped);
    }
    const base = safeHttpBase(config.SONARR_EXTERNAL_URL);

    const toItem = (s: ParsedSeries, libFiles: number): ArrDriftItem => ({
        arrId: s.arrId,
        title: s.title,
        year: s.year,
        tmdbId: s.tmdbId,
        tvdbId: s.tvdbId,
        arrEpisodeFiles: s.arrFiles,
        libraryEpisodeFiles: libFiles,
        link:
            base && s.slug && isSafePathSegment(s.slug)
                ? `${base}/series/${encodePathSegment(s.slug)}`
                : null,
    });

    const missingInLumastra: ArrDriftItem[] = [];
    const missingInArr: ArrDriftItem[] = [];
    parsed.forEach((s, index) => {
        const libFiles = matched.get(index);
        if (libFiles === undefined) {
            if (s.arrFiles > 0) missingInLumastra.push(toItem(s, 0));
        } else if (seriesIsBehind(s.arrFiles, libFiles)) {
            missingInArr.push(toItem(s, libFiles));
        }
    });
    return {
        service: 'sonarr',
        status: 'ok',
        total: fetched.list.length,
        skipped,
        missingInLumastraCount: missingInLumastra.length,
        missingInArrCount: missingInArr.length,
        missingInLumastra: cut(missingInLumastra),
        missingInArr: cut(missingInArr),
    };
}

// ---------------------------------------------------------------------------
// Report, cache, refresh
// ---------------------------------------------------------------------------

async function settle(service: Service, run: () => Promise<ArrDriftServiceReport>) {
    const [result] = await Promise.allSettled([run()]);
    if (result.status === 'fulfilled') return result.value;
    logger.warn('drift report for one service failed unexpectedly', {
        service,
        error: result.reason instanceof Error ? result.reason.name : 'unknown',
    });
    return emptyReport(service, 'unreachable');
}

async function compute(): Promise<ArrDriftResponse> {
    const [radarr, sonarr] = await Promise.all([
        settle('radarr', radarrReport),
        settle('sonarr', sonarrReport),
    ]);
    return { generatedAt: new Date().toISOString(), radarr, sonarr };
}

/** A report worth keeping: no service is in a failed state. */
function isKeepable(report: ArrDriftResponse): boolean {
    const good = (s: Status) => s === 'ok' || s === 'not_configured';
    return good(report.radarr.status) && good(report.sonarr.status);
}

let cached: { expiresAt: number; value: ArrDriftResponse } | null = null;
let inflight: Promise<ArrDriftResponse> | null = null;
let lastForcedAt = 0;

export function _resetArrDriftCache(): void {
    cached = null;
    inflight = null;
    lastForcedAt = 0;
}

/**
 * The report, reused for a few minutes (counted from completion). `force`
 * recomputes even when a cached report exists, but at most once per
 * {@link ARR_DRIFT_REFRESH_MIN_INTERVAL_MS} for everyone; inside that window the
 * cached report is returned. Concurrent callers share one computation. A report
 * with a failed service is never kept.
 */
export function loadArrDriftReport(options: { force?: boolean } = {}): Promise<ArrDriftResponse> {
    if (inflight) return inflight;
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
        const mayForce = options.force && now - lastForcedAt >= ARR_DRIFT_REFRESH_MIN_INTERVAL_MS;
        if (!mayForce) return Promise.resolve(cached.value);
    }
    if (options.force) lastForcedAt = now;
    const run = compute()
        .then((report) => {
            cached = isKeepable(report)
                ? { expiresAt: Date.now() + ARR_DRIFT_CACHE_TTL_MS, value: report }
                : null;
            return report;
        })
        .finally(() => {
            if (inflight === run) inflight = null;
        });
    inflight = run;
    return run;
}

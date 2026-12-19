// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The suggestion chips under the homepage assistant box that need no model:
 * the fixed ones, up to two filled from the user's own history, and up to three
 * that are already answered ("continue <series> · S5E10", "what's out this
 * week?", "<series>: new episode Friday").
 *
 * Answered chips carry the card and the sentence the server built from
 * `resolveSeriesProgress`, in the request locale; clicking one shows them
 * without a model call.
 *
 * History chips read through the same access-scoped queries the assistant
 * tools use, so a chip never names a title the user may not see (any more).
 * A title is library data: it is reduced to one short line and must pass the
 * chip validator, or the chip is dropped.
 *
 * @module server/assistant/home-chips.service
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';
import * as m from '$lib/paraglide/messages.js';
import {
    HomeResolvedChipSchema,
    type HomeChip,
    type HomeChipFixedKey,
    type HomeResolvedChip,
    type HomeTile,
} from '$lib/schemas/assistant-ui.js';
import { findMediaByConstraints } from '$lib/server/database/queries/assistant-rag.queries.js';
import { getRecentWatchedWithTitles } from '$lib/server/database/queries/user-watch-history.queries.js';
import {
    searchAccessBoundary,
    type SearchAccessContext,
} from '$lib/server/utils/search-access-context.js';
import { Logger } from '$lib/server/utils/logger';
import {
    listRecentlyWatchedSeriesAiringSoon,
    listSeriesFollow,
    listSeriesInProgress,
    resolveSeriesProgress,
} from '$lib/server/database/queries/series-progress.queries.js';
import type { SeriesFollow } from '$lib/server/utils/series-follow.js';
import { getExcludedSeriesKeys } from '$lib/server/utils/excluded-series.js';
import { hasExclusions, isCatalogItemExcluded } from '$lib/server/utils/excluded-series-match.js';
import { calendarIncludesMonitored } from './series-calendar.js';
import { untrustedInline } from './assistant-tools/untrusted-text.js';
import { sanitizeChipPart } from './chip-validation.js';
import {
    buildReleasesBlock,
    loadWatchedReleases,
    relativeDayText,
    releaseLocale,
    type ReleaseLocale,
} from './release-week.js';
import { withEpisodeCardExtras } from './episode-card-extras.js';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
import { getExternalIdFor } from '$lib/utils/external-ids.js';
import {
    buildAiringCard,
    buildEpisodeCard,
    cardsBlock,
    progressCard,
    shortEpisodeCode,
} from './series-progress-ui.js';

const logger = Logger.for('AssistantHomeChips');

export const HOME_CHIPS_MAX = 8;
/** Text chips from history ("something like …", "what's new"). */
const HISTORY_CHIPS_MAX = 2;
/** Answered chips ("continue …", "new episode …"). */
const RESOLVED_CHIPS_MAX = 3;
const TITLE_MAX_CHARS = 40;
const NEW_ARRIVAL_DAYS = 7;
/** A series counts as "in progress" when something was watched this recently. */
const IN_PROGRESS_DAYS = 90;
/** Series watched this recently get a chip when a new episode is announced. */
const RECENTLY_WATCHED_DAYS = 30;
const AIRING_SOON_DAYS = 7;
/** Two new-episode chips at most, and only when both series are followed on air. */
const NEW_EPISODE_CHIPS_MAX = 2;
/** An episode that came out this recently, unwatched and playable, gets an "is out" chip. */
const OUT_NOW_DAYS_BACK = 3;
/** "This week for me": announced within a week, or released in the last two days. */
const RELEASES_DAYS_BACK = 2;
/** The chip needs this many different followed series: for one, "new episode …" says it. */
const RELEASES_MIN_SERIES = 2;
const RELEASES_LOAD_LIMIT = 24;
/** Candidates tried before giving up on one answered chip. */
const RESOLVE_CANDIDATES = 3;

export interface HistoryChipArgs {
    sql: postgres.Sql;
    userId: UserId;
    accessCtx: SearchAccessContext;
    /** Request locale; the answered chips are written in it. Default English. */
    locale?: string;
    /** The clock, for tests. */
    now?: Date;
}

type ChipLocale = ReleaseLocale;
const chipLocale = releaseLocale;

/** A library title made safe for a chip, or null when it cannot be shown. */
function chipTitle(raw: unknown): string | null {
    const title = untrustedInline(raw, TITLE_MAX_CHARS);
    if (!title) return null;
    return sanitizeChipPart(title);
}

/** The chip, or null when it does not pass the schema (blocks included). */
function resolvedChip(
    text: string,
    answer: string,
    card: ReturnType<typeof progressCard>,
    proposal?: { title: string; episode: string },
): HomeChip | null {
    if (!card) return null;
    const block = cardsBlock(card);
    if (!block) return null;
    const parsed = HomeResolvedChipSchema.safeParse({
        kind: 'resolved',
        text,
        answer,
        ui: [block],
        ...(proposal ? { proposal } : {}),
    });
    return parsed.success ? parsed.data : null;
}

/** "Continue <series> · S5E10": the in-progress series, answered from its data. */
async function continueChip(args: HistoryChipArgs, locale: ChipLocale): Promise<HomeChip | null> {
    const access = searchAccessBoundary(args.accessCtx);
    const seriesIds = await listSeriesInProgress(args.sql, {
        userId: args.userId,
        access,
        maxAgeDays: IN_PROGRESS_DAYS,
        limit: RESOLVE_CANDIDATES,
    });
    // A series not touched for 90 days is no "how about a bit of …": it stays a plain "Continue".
    const follow = await listSeriesFollow(args.sql, {
        userId: args.userId,
        access,
        seriesIds,
        now: args.now,
    }).catch(() => new Map<string, SeriesFollow>());
    for (const seriesId of seriesIds) {
        const progress = await resolveSeriesProgress(args.sql, {
            userId: args.userId,
            access,
            seriesId,
            // The card is the next episode; the calendar is not needed.
            calendar: false,
        });
        const next = progress?.next;
        if (!progress || !next) continue;
        const title = chipTitle(progress.seriesTitle);
        if (!title) continue;
        const episode = shortEpisodeCode(next.seasonNumber, next.episodeNumber);
        const episodeTitle = sanitizeChipPart(next.title);
        const answer = episodeTitle
            ? m.home_assistant_answer_continue({ episode, title: episodeTitle }, { locale })
            : m.home_assistant_answer_continue_untitled({ episode }, { locale });
        const rawCard = progressCard(progress);
        const [card] = rawCard
            ? await withEpisodeCardExtras(args.sql, args.userId, [rawCard])
            : [null];
        const chip = resolvedChip(
            m.home_assistant_chip_continue_episode({ title, episode }, { locale }),
            answer,
            card,
            follow.get(seriesId) && follow.get(seriesId) !== 'lapsed'
                ? { title, episode }
                : undefined,
        );
        if (chip) return chip;
    }
    return null;
}

/**
 * "<series>: new episode Friday": a lately watched series with an episode
 * announced soon (or out already: the airing card says "available"). The series
 * the user follows on air go first; a second chip is added only when it is a
 * regular one too.
 */
async function newEpisodeChips(
    args: HistoryChipArgs,
    locale: ChipLocale,
    /** Series that already have an "is out" chip. */
    skipSeries: ReadonlySet<string> = new Set(),
): Promise<HomeChip[]> {
    const access = searchAccessBoundary(args.accessCtx);
    const now = args.now ?? new Date();
    const includeMonitored = calendarIncludesMonitored(access);
    const soon = await listRecentlyWatchedSeriesAiringSoon(args.sql, {
        userId: args.userId,
        access,
        withinDays: AIRING_SOON_DAYS,
        watchedWithinDays: RECENTLY_WATCHED_DAYS,
        includeMonitored,
        now,
    });
    // The user's own "hide this series from my calendar" applies to a chip nobody asked for.
    const exclusions = args.accessCtx.username
        ? await getExcludedSeriesKeys(args.accessCtx.username)
        : null;
    let tried = 0;
    const chips: HomeChip[] = [];
    for (const { seriesId, follow } of soon) {
        if (chips.length >= NEW_EPISODE_CHIPS_MAX) break;
        if (skipSeries.has(seriesId)) continue;
        if (chips.length > 0 && follow !== 'regular') break;
        if (
            exclusions &&
            hasExclusions(exclusions) &&
            isCatalogItemExcluded(exclusions, seriesId)
        ) {
            continue;
        }
        if (tried++ >= RESOLVE_CANDIDATES) break;
        const progress = await resolveSeriesProgress(args.sql, {
            userId: args.userId,
            access,
            seriesId,
            includeMonitored,
            now,
        });
        const airing = progress?.nextAiring;
        if (!progress || !airing || airing.seasonNumber === null || airing.episodeNumber === null) {
            continue;
        }
        const title = chipTitle(progress.seriesTitle);
        if (!title) continue;
        const episode = shortEpisodeCode(airing.seasonNumber, airing.episodeNumber);
        const when = relativeDayText(airing.date, now, locale);
        const series = title;
        const answer = airing.available
            ? m.home_assistant_answer_new_episode_available({ series, episode }, { locale })
            : m.home_assistant_answer_new_episode({ series, episode, when }, { locale });
        const chip = resolvedChip(
            m.home_assistant_chip_new_episode({ title, when }, { locale }),
            answer,
            buildAiringCard(progress.seriesId, progress.seriesTitle, airing),
        );
        if (chip) chips.push(chip);
    }
    return chips;
}

/**
 * "<series>: new episode is out": a series the user follows on air (`regular`)
 * has an episode that came out in the last three days, is in the library and
 * not watched yet. The answer is a card that plays it. The earliest such
 * episode of a series is the one offered (the next to watch).
 */
async function outNowChips(
    args: HistoryChipArgs,
    locale: ChipLocale,
): Promise<{ chips: HomeChip[]; seriesIds: Set<string> }> {
    const now = args.now ?? new Date();
    const releases = await loadWatchedReleases({
        sql: args.sql,
        userId: args.userId,
        accessCtx: args.accessCtx,
        daysAhead: 0,
        daysBack: OUT_NOW_DAYS_BACK,
        watchedWithinDays: RECENTLY_WATCHED_DAYS,
        limit: RELEASES_LOAD_LIMIT,
        now,
    });
    // Releases come soonest first: the first per series is the earliest unwatched one.
    const firstPerSeries = new Map<string, (typeof releases)[number]>();
    for (const release of releases) {
        if (
            !release.released ||
            !release.available ||
            !release.episodeId ||
            release.seasonNumber === null ||
            release.episodeNumber === null ||
            firstPerSeries.has(release.seriesId)
        ) {
            continue;
        }
        firstPerSeries.set(release.seriesId, release);
    }
    const none = { chips: [], seriesIds: new Set<string>() };
    if (firstPerSeries.size === 0) return none;
    const follow = await listSeriesFollow(args.sql, {
        userId: args.userId,
        access: searchAccessBoundary(args.accessCtx),
        seriesIds: [...firstPerSeries.keys()],
        now,
    });
    const chips: HomeChip[] = [];
    const seriesIds = new Set<string>();
    // Newest release first: the one the user missed most recently.
    const candidates = [...firstPerSeries.values()]
        .filter((release) => follow.get(release.seriesId) === 'regular')
        .sort((a, b) => b.date.localeCompare(a.date));
    for (const release of candidates) {
        if (chips.length >= NEW_EPISODE_CHIPS_MAX) break;
        const title = chipTitle(release.seriesTitle);
        if (!title || release.seasonNumber === null || release.episodeNumber === null) continue;
        const episode = shortEpisodeCode(release.seasonNumber, release.episodeNumber);
        const [card] = await withEpisodeCardExtras(args.sql, args.userId, [
            buildEpisodeCard(release.seriesId, release.seriesTitle, {
                id: release.episodeId,
                seasonNumber: release.seasonNumber,
                episodeNumber: release.episodeNumber,
                title: release.title,
                releaseDate: release.date,
                available: true,
            }),
        ]);
        const chip = resolvedChip(
            m.home_assistant_chip_new_episode_out({ title }, { locale }),
            m.home_assistant_answer_new_episode_available({ series: title, episode }, { locale }),
            card,
        );
        if (chip) {
            chips.push(chip);
            seriesIds.add(release.seriesId);
        }
    }
    return { chips, seriesIds };
}

/**
 * "What's out this week?": the episodes of the series the user follows that
 * are announced in the next seven days or came out in the last two, as a list.
 * Only for a user who follows at least two such series.
 */
async function thisWeekChip(args: HistoryChipArgs, locale: ChipLocale): Promise<HomeChip | null> {
    const now = args.now ?? new Date();
    const releases = await loadWatchedReleases({
        sql: args.sql,
        userId: args.userId,
        accessCtx: args.accessCtx,
        daysAhead: AIRING_SOON_DAYS,
        daysBack: RELEASES_DAYS_BACK,
        watchedWithinDays: RECENTLY_WATCHED_DAYS,
        limit: RELEASES_LOAD_LIMIT,
        now,
    });
    // Judged on everything loaded: a ten-episode season drop must not hide the second series.
    if (new Set(releases.map((r) => r.seriesId)).size < RELEASES_MIN_SERIES) return null;
    const block = buildReleasesBlock(releases, now, locale);
    if (!block || block.type !== 'releases') return null;
    const parsed = HomeResolvedChipSchema.safeParse({
        kind: 'resolved',
        text: m.home_assistant_chip_this_week({}, { locale }),
        answer: m.home_assistant_answer_this_week({ count: block.items.length }, { locale }),
        ui: [block],
    });
    return parsed.success ? parsed.data : null;
}

/**
 * The answered chips first (continue, this week, new episode), then up to two text chips
 * from the user's history. Never throws: a failing query costs that chip, not
 * the box.
 */
export async function buildHistoryChips(args: HistoryChipArgs): Promise<HomeChip[]> {
    return (await buildHistory(args)).chips;
}

/** The chips, and the new-episode ones on their own (their cards become tiles). */
async function buildHistory(
    args: HistoryChipArgs,
): Promise<{ chips: HomeChip[]; fresh: HomeChip[] }> {
    const access = searchAccessBoundary(args.accessCtx);
    const locale = chipLocale(args.locale);
    const quiet = async (build: () => Promise<HomeChip | null>): Promise<HomeChip | null> => {
        try {
            return await build();
        } catch (err) {
            logger.debug('History chip unavailable', {
                error: err instanceof Error ? err.message : String(err),
            });
            return null;
        }
    };

    const [cont, week, fresh] = await Promise.all([
        quiet(() => continueChip(args, locale)),
        quiet(() => thisWeekChip(args, locale)),
        (async (): Promise<HomeChip[]> => {
            try {
                // An "is out" chip first (playable now); the announced ones fill up to two.
                const out = await outNowChips(args, locale).catch((err: unknown) => {
                    logger.debug('History chip unavailable', {
                        error: err instanceof Error ? err.message : String(err),
                    });
                    return { chips: [] as HomeChip[], seriesIds: new Set<string>() };
                });
                const soon = await newEpisodeChips(args, locale, out.seriesIds);
                return [...out.chips, ...soon].slice(0, NEW_EPISODE_CHIPS_MAX);
            } catch (err) {
                logger.debug('History chip unavailable', {
                    error: err instanceof Error ? err.message : String(err),
                });
                return [];
            }
        })(),
    ]);
    // Two followed series airing: their chips come before "what's out this week", which then
    // falls off the end of the three.
    const ordered = fresh.length > 1 ? [cont, ...fresh, week] : [cont, week, ...fresh];
    const answered = ordered
        .filter((chip): chip is HomeChip => chip !== null)
        .slice(0, RESOLVED_CHIPS_MAX);

    const chips: HomeChip[] = [];
    const attempt = async (build: () => Promise<HomeChip | null>): Promise<void> => {
        if (chips.length >= HISTORY_CHIPS_MAX) return;
        const chip = await quiet(build);
        if (chip) chips.push(chip);
    };
    await attempt(async () => {
        const [last] = await getRecentWatchedWithTitles.all(args.sql, {
            userId: args.userId,
            limit: 1,
            access,
        });
        const title = chipTitle(last?.title);
        return title ? { kind: 'history', template: 'similar', title } : null;
    });
    await attempt(async () => {
        const [fresh] = await findMediaByConstraints(args.sql, {
            userId: args.userId,
            access,
            addedWithinDays: NEW_ARRIVAL_DAYS,
            sortBy: 'newest_added',
            watched: false,
            limit: 1,
        });
        return fresh ? { kind: 'history', template: 'new_this_week' } : null;
    });
    return { chips: [...answered, ...chips], fresh };
}

export const HOME_TILES_MAX = 6;
const CONTINUE_TILES_MAX = 3;
const NEW_TILES_MAX = 2;
const PICK_TILES_MAX = 2;

/** The card of an answered chip, when it is one card. */
function chipCard(chip: HomeChip): RecommendedMovie | null {
    if (chip.kind !== 'resolved') return null;
    for (const block of chip.ui) {
        if (block.type === 'cards' && block.items[0]) return block.items[0];
    }
    return null;
}

/** The next episode of up to three series in progress, most recent first. */
async function continueTiles(args: HistoryChipArgs): Promise<HomeTile[]> {
    const access = searchAccessBoundary(args.accessCtx);
    const seriesIds = await listSeriesInProgress(args.sql, {
        userId: args.userId,
        access,
        maxAgeDays: IN_PROGRESS_DAYS,
        limit: CONTINUE_TILES_MAX,
    });
    const tiles: HomeTile[] = [];
    for (const seriesId of seriesIds) {
        const progress = await resolveSeriesProgress(args.sql, {
            userId: args.userId,
            access,
            seriesId,
            calendar: false,
        });
        // Only "keep watching": an announced episode is a "new" tile, not a continue one.
        const card = progress?.next ? progressCard(progress) : null;
        if (card?.episode) tiles.push({ kind: 'continue', movie: card });
    }
    return tiles;
}

/** Unwatched, well rated titles of the library; a short line for each. */
async function pickTiles(args: HistoryChipArgs): Promise<HomeTile[]> {
    const rows = await findMediaByConstraints(args.sql, {
        userId: args.userId,
        access: searchAccessBoundary(args.accessCtx),
        watched: false,
        sortBy: 'rating',
        limit: PICK_TILES_MAX + 2,
    });
    const tiles: HomeTile[] = [];
    for (const row of rows) {
        if (tiles.length >= PICK_TILES_MAX) break;
        const title = chipTitle(row.title);
        if (!row.media_id || !title || row.in_progress) continue;
        tiles.push({
            kind: 'pick',
            movie: {
                externalIds: { internal: row.media_id },
                title,
                mediaType: row.media_type === 'tv' ? 'series' : 'movie',
                overview: '',
                genres: [],
                isAvailable: true,
                canRequest: false,
                actionUrl: `/watch/${row.media_id}`,
                actionType: 'watch',
            },
        });
    }
    return tiles;
}

/**
 * The poster tiles of the modal's first screen: continue first, then new
 * episodes, then a pick or two; one tile per series, six at most. `fresh` are
 * the new-episode chips `buildHistory` made, so nothing is queried twice. Never
 * throws: a failing source costs its tiles.
 */
export async function buildHomeTiles(
    args: HistoryChipArgs,
    fresh: readonly HomeChip[],
): Promise<HomeTile[]> {
    const quiet = async (build: () => Promise<HomeTile[]>): Promise<HomeTile[]> => {
        try {
            return await build();
        } catch (err) {
            logger.debug('Home tiles unavailable', {
                error: err instanceof Error ? err.message : String(err),
            });
            return [];
        }
    };
    const [cont, picks] = await Promise.all([
        quiet(() => continueTiles(args)),
        quiet(() => pickTiles(args)),
    ]);
    const news: HomeTile[] = fresh.flatMap((chip) => {
        const movie = chipCard(chip);
        return movie ? [{ kind: 'new' as const, movie }] : [];
    });
    const seen = new Set<string>();
    const tiles: HomeTile[] = [];
    const add = (list: readonly HomeTile[], max: number): void => {
        let taken = 0;
        for (const tile of list) {
            const key = getExternalIdFor(tile.movie.externalIds, 'internal') ?? tile.movie.title;
            if (taken >= max || tiles.length >= HOME_TILES_MAX || seen.has(key)) continue;
            seen.add(key);
            tiles.push(tile);
            taken++;
        }
    };
    add(cont, CONTINUE_TILES_MAX);
    add(news, NEW_TILES_MAX);
    add(picks, PICK_TILES_MAX);
    return tiles;
}

/** Both at once: what the homepage cache stores per user. */
export async function buildHistoryChipsAndTiles(
    args: HistoryChipArgs,
): Promise<{ chips: HomeChip[]; tiles: HomeTile[] }> {
    const { chips, fresh } = await buildHistory(args);
    return { chips, tiles: await buildHomeTiles(args, fresh) };
}

/**
 * Identifies the series the user finished most recently ('' when none). The
 * AI chips are regenerated when it changes.
 */
export async function lastFinishedSeriesKey(args: HistoryChipArgs): Promise<string> {
    try {
        const rows = await getRecentWatchedWithTitles.all(args.sql, {
            userId: args.userId,
            limit: 5,
            access: searchAccessBoundary(args.accessCtx),
        });
        const series = rows.find((row) => row.media_type === 'tv');
        return series ? String(series.tmdb_id) : '';
    } catch {
        return '';
    }
}

/**
 * Display order: the answered chips (three at most, "this week" right after
 * "continue"), then up to two history
 * chips, then the AI-written ones, then the fixed ones to fill, eight at most. Fixed chips for a feature the user does
 * not have (Live TV, requests) are left out.
 */
/** Lower case, no accents or punctuation: two chips that differ only there are one. */
function foldChipText(text: string): string {
    return text
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

/** Placeholders that locate the title inside the rendered "continue" text. */
const TITLE_MARK = '\u0001';
const EPISODE_MARK = '\u0002';

/**
 * The series title of a "continue" chip whose text is `text`, or null for any
 * other chip. Read from the paraglide template in each locale: the text is
 * "<before><title><between><episode><after>".
 */
function continueTitleFromText(text: string): string | null {
    for (const locale of ['en', 'de'] as const) {
        const frame = m.home_assistant_chip_continue_episode(
            { title: TITLE_MARK, episode: EPISODE_MARK },
            { locale },
        );
        const [before, rest = ''] = frame.split(TITLE_MARK);
        const [between = '', after = ''] = rest.split(EPISODE_MARK);
        if (!text.startsWith(before) || !text.endsWith(after)) continue;
        const body = text.slice(before.length, text.length - after.length);
        const at = body.lastIndexOf(between);
        if (between && at > 0) return body.slice(0, at);
    }
    return null;
}

/** The series a resolved "continue" chip is for: its proposal title, else the title in its text. */
function continueSeriesTitle(chip: HomeResolvedChip): string | null {
    return chip.proposal?.title ?? continueTitleFromText(chip.text);
}

export function mixChips(
    history: readonly HomeChip[],
    ai: readonly string[],
    opts: {
        liveTv: boolean;
        requests: boolean;
        /** The day's curated list row: its "What's new in …?" chip. */ listLabel?: string | null;
    },
): HomeChip[] {
    const fixedKeys: HomeChipFixedKey[] = ['what_to_watch', 'surprise_me'];
    if (opts.liveTv) fixedKeys.unshift('tv_tonight');
    if (opts.requests) fixedKeys.push('request_something');
    const seen = new Set<string>();
    const fresh = (key: string): boolean => {
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    };
    const historyChips = history
        .filter((chip) => chip.kind !== 'resolved')
        .filter((chip) =>
            chip.kind === 'history'
                ? fresh(`history:${chip.template}:${foldChipText(chip.title ?? '')}`)
                : true,
        )
        .slice(0, HISTORY_CHIPS_MAX);
    const answeredChips = history
        .filter((chip) => chip.kind === 'resolved')
        .slice(0, RESOLVED_CHIPS_MAX);
    // An AI chip about a title a history chip already names says the same thing twice.
    // So does one about the series a shown "continue" chip is for (any AI chip: continue, like, ...).
    const named = [
        ...historyChips.flatMap((chip) =>
            chip.kind === 'history' && chip.title ? [foldChipText(chip.title)] : [],
        ),
        ...answeredChips.flatMap((chip) => {
            const title = continueSeriesTitle(chip);
            return title ? [foldChipText(title)] : [];
        }),
    ];
    const aiChips = ai.filter((text) => {
        const folded = foldChipText(text);
        return (
            !named.some((title) => title && ` ${folded} `.includes(` ${title} `)) &&
            fresh(`ai:${folded}`)
        );
    });
    const chips: HomeChip[] = [
        ...answeredChips,
        ...historyChips,
        ...(opts.listLabel
            ? [{ kind: 'history', template: 'list_new', title: opts.listLabel } satisfies HomeChip]
            : []),
        ...aiChips.map((text): HomeChip => ({ kind: 'ai', text })),
        ...fixedKeys.map((key): HomeChip => ({ kind: 'fixed', key })),
    ];
    return chips.slice(0, HOME_CHIPS_MAX);
}

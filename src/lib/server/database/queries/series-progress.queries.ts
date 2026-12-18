// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Where a user is in a series: the last episode they watched, the one to watch
 * next, how many are left, and whether a new episode is announced.
 *
 * "Which episode is next" is NOT defined here: it is the Next Up model in
 * `builders/next-up-candidates.builder.ts` (anchor on the most recently
 * watched episode, take the first one after it), restricted to one series.
 * This module adds what that builder deliberately leaves to its consumers:
 * the access boundary, the last watched episode, the count of episodes left
 * and the release calendar.
 *
 * Season 0 (specials) is never counted or offered, in the left count and as the
 * anchor alike, because the builder skips it too.
 *
 * Access: a series the caller may not see resolves to `null`, the same answer
 * as a series that does not exist. Episodes are filtered with the shared
 * episode-search predicates (library group, availability, age rating).
 *
 * @module queries/series-progress
 */

/* eslint-disable callback-safety/no-unscoped-media-items -- every read of an episode here takes the caller's MediaAccessBoundary through buildSearchableEpisodeFilter / buildEpisodeAgeFilter (library group, availability, age); the last-watched lookup reads only the user's own history of a series that findVisibleSeries already gated. */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';
import { localDayAsUtcMidnight } from '$lib/server/utils/local-day.js';
import { EPISODE_ORDER_MULTIPLIER } from '$lib/server/utils/jellyfin-units.js';
import {
    hasExclusions,
    isCalendarRowExcluded,
    type SeriesExclusions,
} from '$lib/server/utils/excluded-series-match.js';
import {
    classifySeriesFollow,
    FOLLOW_WINDOW_DAYS,
    followRank,
    type SeriesFollow,
    type SeriesFollowStats,
} from '$lib/server/utils/series-follow.js';
import { buildNextUpCandidateCtes } from './builders/next-up-candidates.builder.js';
import { deniesEverything, type MediaAccessBoundary } from './builders/media-access-boundary.js';
import { getCalendarItemsFromDb, type CalendarRow } from './calendar.queries.js';
import {
    buildAutoEpisodeOrderingJoinFragment,
    buildEpisodeAgeFilter,
    buildSearchableEpisodeFilter,
} from './episode-search.queries.js';

const MS_PER_DAY = 86_400_000;
/** The release calendar is synced about 90 days ahead (release-calendar-sync). */
const CALENDAR_HORIZON_DAYS = 90;
/** Below this a "resume position" is a peek, not a place to continue from. */
const MIN_RESUME_SECONDS = 10;
/** TMDB writes `Episode 12` (`Folge 12`) when an episode has no announced title; feeds say TBA. */
const PLACEHOLDER_TITLE = /^(?:(?:Episode|Folge)\s+\d+|TBA|TBD|N\/A)$/i;

/** The episode's title, or null when it is empty or a placeholder ("Episode 9", "TBA"). */
export function realEpisodeTitle(title: string | null | undefined): string | null {
    const trimmed = title?.trim();
    return trimmed && !PLACEHOLDER_TITLE.test(trimmed) ? trimmed : null;
}

export interface ProgressEpisode {
    id: string;
    seasonNumber: number;
    episodeNumber: number;
    title: string;
    runtimeSeconds: number | null;
    /** `YYYY-MM-DD`, when known. */
    premiereDate: string | null;
}

export interface SeriesNextAiring {
    /** `YYYY-MM-DD`, UTC calendar day from the release calendar. */
    date: string;
    seasonNumber: number | null;
    episodeNumber: number | null;
    /** Null while the episode has no announced title. */
    title: string | null;
    /** The catalog episode, when there is one (monitored-only entries have none). */
    episodeId: string | null;
    /** The file is already in the library: it can be played now. */
    available: boolean;
}

export interface SeriesProgress {
    seriesId: string;
    seriesTitle: string;
    /** The user has watched at least one regular episode. */
    started: boolean;
    lastWatched: (ProgressEpisode & { watchedAt: string | null }) | null;
    /** The episode to watch next; null when there is none to offer. */
    next: (ProgressEpisode & { resumePositionSeconds: number | null }) | null;
    /** Playable, unwatched regular episodes after the last watched one. */
    episodesLeft: number;
    /** Started, and nothing playable is left. */
    finished: boolean;
    /** The earliest announced episode that is not out yet, if any. */
    nextAiring: SeriesNextAiring | null;
}

export interface ResolveSeriesProgressArgs {
    userId: UserId;
    access: MediaAccessBoundary;
    seriesId: string;
    /**
     * Also read the arr gap-fill part of the calendar. The caller decides, like
     * `/api/calendar` does; the calendar query still refuses it for a restricted
     * boundary. Default false.
     */
    includeMonitored?: boolean;
    /**
     * Read the release calendar at all. Callers pass false for a principal that
     * `/api/calendar` would refuse (age-restricted profiles). Default true.
     */
    calendar?: boolean;
    /** The clock, for tests. */
    now?: Date;
}

interface EpisodeRow {
    id: string;
    season_number: number | string;
    episode_number: number | string;
    title: string | null;
    runtime_seconds: number | null;
    premiere_date: Date | string | null;
}

/** A stored calendar date (the release calendar reduces to the UTC day). */
function utcDay(date: Date): string {
    return date.toISOString().split('T')[0];
}

function isoDay(value: Date | string | null): string | null {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : utcDay(date);
}

function toEpisode(row: EpisodeRow): ProgressEpisode {
    return {
        id: row.id,
        seasonNumber: Number(row.season_number),
        episodeNumber: Number(row.episode_number),
        title: row.title ?? '',
        runtimeSeconds: row.runtime_seconds != null ? Number(row.runtime_seconds) : null,
        premiereDate: isoDay(row.premiere_date),
    };
}

/** The series, when it exists, is active and has an episode this caller may see. */
async function findVisibleSeries(
    sql: postgres.Sql,
    seriesId: string,
    access: MediaAccessBoundary,
): Promise<{ id: string; title: string } | null> {
    const [row] = await sql<{ id: string; title: string }[]>`
        SELECT series.id, series.title
        FROM media_items series
        WHERE series.id = ${seriesId}::uuid
          AND series.media_type = 'tv'
          AND series.status = 'active'
          AND EXISTS (
              SELECT 1
              FROM media_items season
              JOIN media_items ep ON ep.parent_id = season.id AND ep.media_type = 'episode'
              WHERE season.parent_id = series.id
                AND season.media_type = 'season'
                ${buildSearchableEpisodeFilter(sql, access.library)}
                ${buildEpisodeAgeFilter(sql, access.age)}
          )
    `;
    return row ?? null;
}

/** The most recently watched regular episode of the series, with its order key. */
async function findLastWatched(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
    access: MediaAccessBoundary,
): Promise<{ episode: ProgressEpisode; watchedAt: string | null; order: number } | null> {
    const [row] = await sql<(EpisodeRow & { watched_at: Date | string | null; ord: number })[]>`
        SELECT
            ep.id,
            COALESCE(eo.order_season_number, ep.season_number) AS season_number,
            COALESCE(eo.order_episode_number, ep.episode_number) AS episode_number,
            ep.title,
            ep.runtime_seconds,
            ep.premiere_date,
            st.last_watched_at AS watched_at,
            (COALESCE(eo.order_season_number, ep.season_number) * ${EPISODE_ORDER_MULTIPLIER}
             + COALESCE(eo.order_episode_number, ep.episode_number))::float8 AS ord
        FROM user_media_state st
        JOIN media_items ep ON ep.id = st.media_id AND ep.media_type = 'episode'
        JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
        ${buildAutoEpisodeOrderingJoinFragment(sql, 'ep')}
        WHERE st.user_id = ${userId}
          AND st.is_watched = true
          AND season.parent_id = ${seriesId}::uuid
          AND COALESCE(eo.order_season_number, ep.season_number) > 0
          AND (seo.media_id IS NULL OR eo.episode_media_id IS NOT NULL)
          ${buildSearchableEpisodeFilter(sql, access.library)}
          ${buildEpisodeAgeFilter(sql, access.age)}
        ORDER BY st.last_watched_at DESC NULLS LAST, ord DESC
        LIMIT 1
    `;
    if (!row) return null;
    return {
        episode: toEpisode(row),
        watchedAt: row.watched_at ? new Date(row.watched_at).toISOString() : null,
        order: Number(row.ord),
    };
}

/** The Next Up episode of this series, through the shared builder. */
async function findNextEpisode(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
    access: MediaAccessBoundary,
): Promise<(ProgressEpisode & { resumePositionSeconds: number | null }) | null> {
    const [row] = await sql<(EpisodeRow & { resume_ms: number | null; watched: boolean | null })[]>`
        ${buildNextUpCandidateCtes(sql, {
            userId,
            // No cutoff: asking for a series is not "recent activity".
            maxAgeDays: 0,
            seriesId,
            requireActiveStatus: true,
            // "Where am I in X?" names the series: a dismissal from Continue
            // Watching or "Not interested" does not hide it from its own answer.
            includeDismissed: true,
        })}
        SELECT
            ep.id,
            ne.season_number,
            ne.episode_number,
            ep.title,
            ep.runtime_seconds,
            ep.premiere_date,
            st.resume_position_ms AS resume_ms,
            st.is_watched AS watched
        FROM next_up_candidates ne
        JOIN media_items ep ON ep.id = ne.media_id
        JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
        LEFT JOIN user_media_state st ON st.user_id = ${userId} AND st.media_id = ep.id
        WHERE ne.series_id = ${seriesId}::uuid
          ${buildSearchableEpisodeFilter(sql, access.library)}
          ${buildEpisodeAgeFilter(sql, access.age)}
        LIMIT 1
    `;
    if (!row) return null;
    const resumeSeconds =
        row.resume_ms != null && !row.watched ? Math.floor(Number(row.resume_ms) / 1000) : 0;
    return {
        ...toEpisode(row),
        resumePositionSeconds: resumeSeconds >= MIN_RESUME_SECONDS ? resumeSeconds : null,
    };
}

/**
 * One named episode (season and episode number as the user counts them) of a
 * series, playable and visible to the caller, watched or not. For "S1E20",
 * "episode 5": the user picked it, so a watched one is a rewatch.
 */
export async function findSeriesEpisode(
    sql: postgres.Sql,
    args: {
        userId: UserId;
        access: MediaAccessBoundary;
        seriesId: string;
        season: number;
        episode: number;
    },
): Promise<(ProgressEpisode & { resumePositionSeconds: number | null; watched: boolean }) | null> {
    const { userId, access, seriesId } = args;
    if (deniesEverything(access)) return null;
    const [row] = await sql<(EpisodeRow & { resume_ms: number | null; watched: boolean | null })[]>`
        SELECT
            ep.id,
            COALESCE(eo.order_season_number, ep.season_number) AS season_number,
            COALESCE(eo.order_episode_number, ep.episode_number) AS episode_number,
            ep.title,
            ep.runtime_seconds,
            ep.premiere_date,
            st.resume_position_ms AS resume_ms,
            st.is_watched AS watched
        FROM media_items ep
        JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
        ${buildAutoEpisodeOrderingJoinFragment(sql, 'ep')}
        LEFT JOIN user_media_state st ON st.user_id = ${userId} AND st.media_id = ep.id
        WHERE ep.media_type = 'episode'
          AND ep.status = 'active'
          AND season.parent_id = ${seriesId}::uuid
          AND COALESCE(eo.order_season_number, ep.season_number) = ${args.season}
          AND COALESCE(eo.order_episode_number, ep.episode_number) = ${args.episode}
          AND (seo.media_id IS NULL OR eo.episode_media_id IS NOT NULL)
          ${buildSearchableEpisodeFilter(sql, access.library)}
          ${buildEpisodeAgeFilter(sql, access.age)}
        LIMIT 1
    `;
    if (!row) return null;
    const watched = row.watched === true;
    const resumeSeconds =
        row.resume_ms != null && !watched ? Math.floor(Number(row.resume_ms) / 1000) : 0;
    return {
        ...toEpisode(row),
        watched,
        resumePositionSeconds: resumeSeconds >= MIN_RESUME_SECONDS ? resumeSeconds : null,
    };
}

/** Playable regular episodes after `afterOrder` that the user has not watched. */
async function countEpisodesLeft(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
    access: MediaAccessBoundary,
    afterOrder: number,
): Promise<number> {
    const [row] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n
        FROM media_items ep
        JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
        ${buildAutoEpisodeOrderingJoinFragment(sql, 'ep')}
        WHERE ep.media_type = 'episode'
          AND season.parent_id = ${seriesId}::uuid
          AND COALESCE(eo.order_season_number, ep.season_number) > 0
          AND (seo.media_id IS NULL OR eo.episode_media_id IS NOT NULL)
          AND (COALESCE(eo.order_season_number, ep.season_number) * ${EPISODE_ORDER_MULTIPLIER}
               + COALESCE(eo.order_episode_number, ep.episode_number)) > ${afterOrder}
          AND NOT EXISTS (
              SELECT 1 FROM user_media_state w
              WHERE w.user_id = ${userId} AND w.media_id = ep.id AND w.is_watched = true
          )
          ${buildSearchableEpisodeFilter(sql, access.library)}
          ${buildEpisodeAgeFilter(sql, access.age)}
    `;
    return row?.n ?? 0;
}

function calendarOrder(a: CalendarRow, b: CalendarRow): number {
    return (
        (a.premiere_date ?? '').localeCompare(b.premiere_date ?? '') ||
        (a.season_number ?? 0) - (b.season_number ?? 0) ||
        (a.episode_number ?? 0) - (b.episode_number ?? 0)
    );
}

/**
 * Calendar episodes that are still to come: dated today or later, regular
 * seasons only, and not an episode that is already out (its file is in the
 * library and its day is today or past) or already watched.
 */
async function upcomingCalendarEpisodes(
    sql: postgres.Sql,
    userId: UserId,
    access: MediaAccessBoundary,
    includeMonitored: boolean,
    start: Date,
    end: Date,
    onlySeriesIds: ReadonlySet<string> | null,
): Promise<CalendarRow[]> {
    // `start` is midnight UTC of the server's local day: its UTC day IS today.
    const today = utcDay(start);
    const rows = (await getCalendarItemsFromDb(sql, start, end, access, includeMonitored)).filter(
        (r) =>
            r.media_type === 'episode' &&
            r.series_id !== null &&
            (onlySeriesIds === null || onlySeriesIds.has(r.series_id)) &&
            (r.season_number ?? 1) > 0 &&
            r.premiere_date !== null &&
            r.premiere_date >= today &&
            !(r.source === 'catalog' && r.has_files && r.premiere_date <= today),
    );
    const ids = rows.map((r) => r.id).filter((id): id is string => id !== null);
    if (ids.length === 0) return rows.sort(calendarOrder);
    const watched = await sql<{ media_id: string }[]>`
        SELECT media_id FROM user_media_state
        WHERE user_id = ${userId} AND media_id = ANY(${ids}::uuid[]) AND is_watched = true
    `;
    const seen = new Set(watched.map((w) => w.media_id));
    return rows.filter((r) => r.id === null || !seen.has(r.id)).sort(calendarOrder);
}

function toNextAiring(row: CalendarRow): SeriesNextAiring {
    const title = realEpisodeTitle(row.title);
    return {
        date: row.premiere_date ?? '',
        seasonNumber: row.season_number,
        episodeNumber: row.episode_number,
        title,
        episodeId: row.id,
        // A monitored row's has_file describes the arr instance, not this library.
        available: row.source !== 'monitored' && row.has_files && row.id !== null,
    };
}

/**
 * Where the user is in one series. `null` when the series does not exist or the
 * caller may not see it.
 */
export async function resolveSeriesProgress(
    sql: postgres.Sql,
    args: ResolveSeriesProgressArgs,
): Promise<SeriesProgress | null> {
    const { userId, access, seriesId } = args;
    if (deniesEverything(access)) return null;

    const series = await findVisibleSeries(sql, seriesId, access);
    if (!series) return null;

    const now = args.now ?? new Date();
    const start = localDayAsUtcMidnight(now);
    const end = new Date(start.getTime() + CALENDAR_HORIZON_DAYS * MS_PER_DAY);

    const [last, next, calendar] = await Promise.all([
        findLastWatched(sql, userId, seriesId, access),
        findNextEpisode(sql, userId, seriesId, access),
        args.calendar === false
            ? Promise.resolve([])
            : upcomingCalendarEpisodes(
                  sql,
                  userId,
                  access,
                  args.includeMonitored === true,
                  start,
                  end,
                  new Set([seriesId]),
              ),
    ]);
    const episodesLeft = await countEpisodesLeft(sql, userId, seriesId, access, last?.order ?? 0);
    const started = last !== null;
    const airing = calendar[0];

    return {
        seriesId,
        seriesTitle: series.title,
        started,
        lastWatched: last ? { ...last.episode, watchedAt: last.watchedAt } : null,
        next,
        episodesLeft,
        finished: started && episodesLeft === 0,
        nextAiring: airing ? toNextAiring(airing) : null,
    };
}

export interface ListSeriesInProgressArgs {
    userId: UserId;
    access: MediaAccessBoundary;
    /** Series whose latest watch activity is older than this are left out. */
    maxAgeDays: number;
    limit: number;
}

/**
 * Series the user is part-way through, most recently watched first: those the
 * Next Up model has a playable next episode for.
 */
export async function listSeriesInProgress(
    sql: postgres.Sql,
    args: ListSeriesInProgressArgs,
): Promise<string[]> {
    if (deniesEverything(args.access)) return [];
    const rows = await sql<{ series_id: string }[]>`
        ${buildNextUpCandidateCtes(sql, {
            userId: args.userId,
            maxAgeDays: args.maxAgeDays,
            requireActiveStatus: true,
        })}
        SELECT ne.series_id
        FROM next_up_candidates ne
        JOIN media_items ep ON ep.id = ne.media_id
        JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
        WHERE true
          ${buildSearchableEpisodeFilter(sql, args.access.library)}
          ${buildEpisodeAgeFilter(sql, args.access.age)}
        ORDER BY ne.last_watched_at DESC NULLS LAST
        LIMIT ${args.limit}
    `;
    return rows.map((r) => r.series_id);
}

/**
 * Titles of the series the user has EPISODE-level progress in (see
 * `listSeriesInProgress`), most recently watched first. A series that only has
 * a series-level "watched" row (the January 2026 migration stamped some) has no
 * episode progress and is not listed.
 */
export async function listSeriesInProgressTitles(
    sql: postgres.Sql,
    args: ListSeriesInProgressArgs,
): Promise<string[]> {
    const ids = await listSeriesInProgress(sql, args);
    if (ids.length === 0) return [];
    const rows = await sql<{ id: string; title: string }[]>`
        SELECT id, title FROM media_items WHERE id IN ${sql(ids)}
    `;
    const byId = new Map(rows.map((r) => [r.id, r.title]));
    return ids.flatMap((id) => {
        const title = byId.get(id);
        return title ? [title] : [];
    });
}

export interface ListNextAiringArgs {
    userId: UserId;
    access: MediaAccessBoundary;
    seriesIds: readonly string[];
    includeMonitored?: boolean;
    now?: Date;
}

/**
 * The next announced, unwatched episode of each given series, from ONE read of
 * the 90-day release calendar (plus one watched-state lookup) however many
 * series are asked for. `resolveSeriesProgress` does the same per series.
 */
export async function listNextAiringForSeries(
    sql: postgres.Sql,
    args: ListNextAiringArgs,
): Promise<Map<string, SeriesNextAiring>> {
    const result = new Map<string, SeriesNextAiring>();
    if (deniesEverything(args.access) || args.seriesIds.length === 0) return result;
    const start = localDayAsUtcMidnight(args.now ?? new Date());
    const end = new Date(start.getTime() + CALENDAR_HORIZON_DAYS * MS_PER_DAY);
    const rows = await upcomingCalendarEpisodes(
        sql,
        args.userId,
        args.access,
        args.includeMonitored === true,
        start,
        end,
        new Set(args.seriesIds),
    );
    // Soonest first: the first row of a series is its next episode.
    for (const row of rows) {
        if (row.series_id && !result.has(row.series_id)) {
            result.set(row.series_id, toNextAiring(row));
        }
    }
    return result;
}

export interface ListSeriesFollowStatsArgs {
    userId: UserId;
    access: MediaAccessBoundary;
    seriesIds: readonly string[];
    now?: Date;
}

/**
 * Follow signal per series: the aired regular episodes of the last 180 days
 * the caller may see, how many the user watched, the median days between air
 * and watch, and the last watch of any regular episode. A series without a
 * visible episode is absent from the map.
 */
export async function listSeriesFollowStats(
    sql: postgres.Sql,
    args: ListSeriesFollowStatsArgs,
): Promise<Map<string, SeriesFollowStats>> {
    const result = new Map<string, SeriesFollowStats>();
    if (deniesEverything(args.access) || args.seriesIds.length === 0) return result;
    const now = args.now ?? new Date();
    const today = utcDay(localDayAsUtcMidnight(now));
    const since = utcDay(
        new Date(localDayAsUtcMidnight(now).getTime() - FOLLOW_WINDOW_DAYS * MS_PER_DAY),
    );
    const ids = [...args.seriesIds];
    const rows = await sql<
        {
            series_id: string;
            aired: number;
            watched: number;
            median_lag: number | null;
            last_watched_at: Date | string | null;
        }[]
    >`
        WITH recent AS (
            SELECT season.parent_id AS series_id,
                   count(*)::int AS aired,
                   count(st.media_id)::int AS watched,
                   percentile_cont(0.5) WITHIN GROUP (
                       ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (
                           (st.last_watched_at AT TIME ZONE 'UTC') - ep.premiere_date::date::timestamp
                       )) / 86400)
                   )::float8 AS median_lag
            FROM media_items ep
            JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
            LEFT JOIN user_media_state st
                   ON st.media_id = ep.id AND st.user_id = ${args.userId} AND st.is_watched = true
            WHERE ep.media_type = 'episode'
              AND season.parent_id = ANY(${ids}::uuid[])
              AND ep.season_number > 0
              AND ep.premiere_date::date BETWEEN ${since}::date AND ${today}::date
              ${buildSearchableEpisodeFilter(sql, args.access.library)}
              ${buildEpisodeAgeFilter(sql, args.access.age)}
            GROUP BY season.parent_id
        ),
        last AS (
            SELECT season.parent_id AS series_id, max(st.last_watched_at) AS last_watched_at
            FROM user_media_state st
            JOIN media_items ep ON ep.id = st.media_id AND ep.media_type = 'episode'
            JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
            WHERE st.user_id = ${args.userId}
              AND st.is_watched = true
              AND season.parent_id = ANY(${ids}::uuid[])
              AND ep.season_number > 0
              ${buildSearchableEpisodeFilter(sql, args.access.library)}
              ${buildEpisodeAgeFilter(sql, args.access.age)}
            GROUP BY season.parent_id
        )
        SELECT s.id AS series_id,
               COALESCE(recent.aired, 0) AS aired,
               COALESCE(recent.watched, 0) AS watched,
               recent.median_lag,
               last.last_watched_at
        FROM unnest(${ids}::uuid[]) AS s(id)
        LEFT JOIN recent ON recent.series_id = s.id
        LEFT JOIN last ON last.series_id = s.id
        WHERE recent.series_id IS NOT NULL OR last.series_id IS NOT NULL
    `;
    for (const r of rows) {
        result.set(r.series_id, {
            recentAired: Number(r.aired),
            recentWatched: Number(r.watched),
            medianLagDays: r.median_lag !== null ? Number(r.median_lag) : null,
            lastWatchedAt: r.last_watched_at ? new Date(r.last_watched_at) : null,
        });
    }
    return result;
}

/** `regular` / `lapsed` / `casual` per series; a series without visible episodes is absent. */
export async function listSeriesFollow(
    sql: postgres.Sql,
    args: ListSeriesFollowStatsArgs,
): Promise<Map<string, SeriesFollow>> {
    const now = args.now ?? new Date();
    const stats = await listSeriesFollowStats(sql, { ...args, now });
    const result = new Map<string, SeriesFollow>();
    for (const [id, s] of stats) result.set(id, classifySeriesFollow(s, now));
    return result;
}

export interface ListSeriesAiringSoonArgs {
    userId: UserId;
    access: MediaAccessBoundary;
    /** Announced within this many days from today. */
    withinDays: number;
    /** The user watched an episode of the series within this many days. */
    watchedWithinDays: number;
    includeMonitored?: boolean;
    now?: Date;
}

/**
 * Series the user watched lately that have an episode announced soon: the
 * ones they follow on air (`regular`) first, then the soonest first. One entry
 * per series.
 */
export async function listRecentlyWatchedSeriesAiringSoon(
    sql: postgres.Sql,
    args: ListSeriesAiringSoonArgs,
): Promise<Array<{ seriesId: string; date: string; follow: SeriesFollow }>> {
    if (deniesEverything(args.access)) return [];
    const now = args.now ?? new Date();
    const start = localDayAsUtcMidnight(now);
    const end = new Date(start.getTime() + args.withinDays * MS_PER_DAY);
    const rows = await upcomingCalendarEpisodes(
        sql,
        args.userId,
        args.access,
        args.includeMonitored === true,
        start,
        end,
        null,
    );
    const seriesIds = [...new Set(rows.map((r) => r.series_id).filter((id): id is string => !!id))];
    if (seriesIds.length === 0) return [];
    const since = new Date(now.getTime() - args.watchedWithinDays * MS_PER_DAY);
    const watched = await sql<{ series_id: string }[]>`
        SELECT DISTINCT season.parent_id AS series_id
        FROM user_media_state st
        JOIN media_items ep ON ep.id = st.media_id AND ep.media_type = 'episode'
        JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
        WHERE st.user_id = ${args.userId}
          AND st.is_watched = true
          AND st.last_watched_at >= ${since}
          AND season.parent_id = ANY(${seriesIds}::uuid[])
    `;
    const recent = new Set(watched.map((w) => w.series_id));
    const stats = await listSeriesFollowStats(sql, {
        userId: args.userId,
        access: args.access,
        seriesIds: [...recent],
        now,
    });
    const follow = new Map<string, SeriesFollow>();
    for (const [id, st] of stats) follow.set(id, classifySeriesFollow(st, now));
    const result: Array<{ seriesId: string; date: string; follow: SeriesFollow }> = [];
    const done = new Set<string>();
    for (const row of rows) {
        const id = row.series_id;
        if (!id || !recent.has(id) || done.has(id) || !row.premiere_date) continue;
        done.add(id);
        result.push({ seriesId: id, date: row.premiere_date, follow: follow.get(id) ?? 'casual' });
    }
    // Regular series first, the ones watched closest to air time ahead (this decides which two
    // get a chip); within a tie the soonest date order stays.
    const lag = (id: string): number => Math.floor(stats.get(id)?.medianLagDays ?? 99);
    return result.sort(
        (a, b) =>
            followRank(a.follow) - followRank(b.follow) ||
            (a.follow === 'regular' ? lag(a.seriesId) - lag(b.seriesId) : 0),
    );
}

export interface ListWatchedSeriesReleasesArgs {
    userId: UserId;
    access: MediaAccessBoundary;
    /** Announced up to this many local days from today (today included). */
    daysAhead: number;
    /** Released up to this many local days before today. */
    daysBack: number;
    /** The user watched or started an episode of the series within this many days. */
    watchedWithinDays: number;
    /** The user's own "hide from my calendar" mutes; a muted series is left out. */
    exclusions?: SeriesExclusions | null;
    includeMonitored?: boolean;
    /** At most this many rows. */
    limit: number;
    now?: Date;
}

export interface WatchedSeriesRelease {
    seriesId: string;
    seriesTitle: string;
    /** The catalog episode, when there is one (monitored-only entries have none). */
    episodeId: string | null;
    seasonNumber: number | null;
    episodeNumber: number | null;
    /** Null while the episode has no announced title or only a placeholder. */
    title: string | null;
    /** `YYYY-MM-DD`, the release calendar's day. */
    date: string;
    /** The day is today or past: the episode is out. */
    released: boolean;
    /** The file is in the library: it can be played now. */
    available: boolean;
}

/**
 * The calendar for the series the user is following: episodes released in the
 * last `daysBack` local days or announced in the next `daysAhead`, of series
 * the user watched (or started) within `watchedWithinDays`. Soonest first, the
 * episodes the user has already watched left out.
 *
 * Reads the calendar through the caller's boundary, so library groups,
 * availability and the age rating apply as they do for `/api/calendar`.
 */
export async function listWatchedSeriesReleases(
    sql: postgres.Sql,
    args: ListWatchedSeriesReleasesArgs,
): Promise<WatchedSeriesRelease[]> {
    if (deniesEverything(args.access)) return [];
    const now = args.now ?? new Date();
    const today = localDayAsUtcMidnight(now);
    const todayDay = utcDay(today);
    const start = new Date(today.getTime() - args.daysBack * MS_PER_DAY);
    const end = new Date(today.getTime() + args.daysAhead * MS_PER_DAY);
    const exclusions = args.exclusions && hasExclusions(args.exclusions) ? args.exclusions : null;

    const rows = (
        await getCalendarItemsFromDb(sql, start, end, args.access, args.includeMonitored === true)
    ).filter(
        (r) =>
            r.media_type === 'episode' &&
            r.series_id !== null &&
            (r.season_number ?? 1) > 0 &&
            r.premiere_date !== null &&
            !(exclusions && isCalendarRowExcluded(exclusions, r)),
    );
    if (rows.length === 0) return [];

    const seriesIds = [...new Set(rows.map((r) => r.series_id as string))];
    const since = new Date(now.getTime() - args.watchedWithinDays * MS_PER_DAY);
    const followed = await sql<{ series_id: string }[]>`
        SELECT DISTINCT season.parent_id AS series_id
        FROM user_media_state st
        JOIN media_items ep ON ep.id = st.media_id AND ep.media_type = 'episode'
        JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
        WHERE st.user_id = ${args.userId}
          AND season.parent_id = ANY(${seriesIds}::uuid[])
          AND (
              (st.is_watched = true AND st.last_watched_at >= ${since})
              OR (st.resume_position_ms > 0 AND st.last_event_at >= ${since})
          )
    `;
    const followedIds = new Set(followed.map((f) => f.series_id));
    const wanted = rows.filter((r) => followedIds.has(r.series_id as string));
    if (wanted.length === 0) return [];

    const episodeIds = wanted.map((r) => r.id).filter((id): id is string => id !== null);
    const seen = new Set<string>();
    if (episodeIds.length > 0) {
        const done = await sql<{ media_id: string }[]>`
            SELECT media_id FROM user_media_state
            WHERE user_id = ${args.userId} AND media_id = ANY(${episodeIds}::uuid[])
              AND is_watched = true
        `;
        for (const d of done) seen.add(d.media_id);
    }

    return wanted
        .filter((r) => r.id === null || !seen.has(r.id))
        .sort(
            (a, b) =>
                calendarOrder(a, b) || (a.series_name ?? '').localeCompare(b.series_name ?? ''),
        )
        .slice(0, args.limit)
        .map((r) => ({
            seriesId: r.series_id as string,
            seriesTitle: r.series_name ?? '',
            episodeId: r.id,
            seasonNumber: r.season_number,
            episodeNumber: r.episode_number,
            title: realEpisodeTitle(r.title),
            date: r.premiere_date as string,
            released: (r.premiere_date as string) <= todayDay,
            // A monitored row's has_files describes the arr instance, not this library.
            available: r.source !== 'monitored' && r.has_files && r.id !== null,
        }));
}

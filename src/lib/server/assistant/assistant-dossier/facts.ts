// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The facts behind the assistant's taste dossier: what one user watches, rates,
 * listens to and has left open, computed in SQL and returned as a plain object
 * (ids, titles, counts, days). Nothing here is written by a model, so nothing
 * can be hallucinated; `render.ts` turns the object into prompt text.
 *
 * ACCESS. Every title passes the caller's access boundary (library groups and
 * age ceiling) in the query that reads it, never afterwards: a title the user
 * watched or rated that now sits in a denied library group, or above their age
 * ceiling, is not in the result at all. Episodes are judged by their series.
 * `getUserRecentRatings`, which the chat prompt's ratings context and the AI chips
 * read, does NOT do this.
 *
 * A section whose query fails is left out (and logged without content): a
 * dossier with a hole is better than no answer.
 *
 * @module server/assistant/assistant-dossier/facts
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';
import { Logger } from '$lib/server/utils/logger.js';
import {
    searchAccessBoundary,
    type SearchAccessContext,
} from '$lib/server/utils/search-access-context.js';
import { buildLibraryAccessFilter } from '$lib/server/database/queries/builders/library-access.builder.js';
import { buildAgeRatingFilter } from '$lib/server/database/queries/builders/age-rating.builder.js';
import { deniesEverything } from '$lib/server/database/queries/builders/media-access-boundary.js';
import { listNextAiringForSeries } from '$lib/server/database/queries/series-progress.queries.js';
import { calendarIncludesMonitored } from '../series-calendar.js';
import type { AssistantContextSize } from '../assistant-context-size.js';
import { deviceLabel } from './device-kind.js';

const logger = Logger.for('AssistantDossier');

/** Days of history the habit, music and Live TV sections look at. */
export const DOSSIER_WINDOW_DAYS = 90;
/** In progress and untouched for longer than this: dropped, not open. */
export const DOSSIER_DROPPED_AFTER_DAYS = 60;
/** A session shorter than this is a peek, not watching (personal stats use the same). */
const MIN_SESSION_SECONDS = 60;
/** Rating of 8 or more is a like, 4 or less a dislike. */
export const LIKE_MIN_RATING = 8;
export const DISLIKE_MAX_RATING = 4;

export interface DossierLimits {
    /** Titles per list. */
    readonly titles: number;
    /** Channels, artists and devices. */
    readonly short: number;
    /** Sections only the large form has. */
    readonly extended: boolean;
}

export const DOSSIER_LIMITS: Readonly<Record<AssistantContextSize, DossierLimits>> = {
    compact: { titles: 12, short: 5, extended: false },
    large: { titles: 50, short: 10, extended: true },
};

export type Daypart = 'night' | 'morning' | 'afternoon' | 'evening';

export interface DossierTitle {
    id: string;
    title: string;
}

export interface DossierRated extends DossierTitle {
    mediaType: 'movie' | 'tv';
    rating: number;
}

export interface DossierOpenSeries extends DossierTitle {
    /** `S3E4`, the last episode watched. */
    lastEpisode: string | null;
    /** `YYYY-MM-DD`, local day. */
    lastWatchedDay: string;
    /** Playable episodes after the last watched one; null when the lookup failed. */
    episodesLeft: number | null;
    /** `YYYY-MM-DD` of the next announced episode that is not out yet. */
    nextAirDay: string | null;
    nextAirEpisode: string | null;
}

export interface DossierDropped extends DossierTitle {
    lastEpisode: string | null;
    lastWatchedDay: string;
    episodesWatched: number;
    rating: number | null;
}

export interface DossierRecentTitle extends DossierTitle {
    /** `YYYY-MM-DD`, local day. */
    day: string;
}

/** Titles on the RECENTLY FINISHED line. */
export const RECENTLY_FINISHED_LIMIT = 12;

export interface DossierRewatch extends DossierTitle {
    mediaType: 'movie' | 'tv';
    times: number;
}

export interface DossierMovie extends DossierTitle {
    day: string;
    rating: number | null;
    finished: boolean;
}

export interface DossierWatchlistItem extends DossierTitle {
    mediaType: 'movie' | 'tv';
}

export interface DossierDevice {
    label: string;
    sessions: number;
    minutes: number;
    daypart: Daypart;
    /** 0 = Sunday. */
    topWeekday: number;
}

export interface DossierHabits {
    sessions: number;
    minutes: number;
    /** Minutes per weekday, index 0 = Sunday. */
    weekdayMinutes: number[];
    /** Sessions per daypart. */
    daypartSessions: Record<Daypart, number>;
    devices: DossierDevice[];
}

export interface DossierPreferences {
    audioLanguage: string | null;
    subtitleLanguage: string | null;
    subtitlesEnabled: boolean | null;
    autoplayNext: boolean | null;
    preferOriginalAudio: boolean | null;
}

export interface DossierArtist {
    id: string;
    name: string;
    plays: number;
    skips: number;
    activeDays: number;
}

export interface DossierMusic {
    artists: DossierArtist[];
    plays: number;
    skips: number;
}

export interface DossierChannel {
    id: string;
    name: string;
    views: number;
    /** The weekday and hour this channel is most often started at. */
    topSlot: { weekday: number; hour: number } | null;
}

export interface DossierFacts {
    version: 1;
    size: AssistantContextSize;
    preferences: DossierPreferences | null;
    habits: DossierHabits | null;
    /** Sections whose query failed: the text says so instead of reading as an empty user. */
    failedSections: string[];
    likes: DossierRated[];
    dislikes: DossierRated[];
    openSeries: DossierOpenSeries[];
    /** Finished movies and series, newest first (at most RECENTLY_FINISHED_LIMIT). */
    recentlyFinished: DossierRecentTitle[];
    dropped: DossierDropped[];
    rewatches: DossierRewatch[];
    movies: DossierMovie[];
    /** Median runtime of finished movies in the last year, minutes. */
    typicalMovieMinutes: number | null;
    watchlist: DossierWatchlistItem[];
    watchlistTotal: number;
    favourites: DossierWatchlistItem[];
    mutedSeries: DossierTitle[];
    followedSeries: DossierTitle[];
    hiddenFromContinueWatching: DossierTitle[];
    music: DossierMusic | null;
    /** Null when the user may not see Live TV. */
    liveTv: DossierChannel[] | null;
}

/** One title of the RECENT line. */
export interface RecentPlay {
    /** Movie id, or the SERIES id for an episode (the key the user deletes it by). */
    id?: string;
    kind?: 'movie' | 'series';
    title: string;
    /** `S3E4` for an episode. */
    episode: string | null;
}

export function emptyDossierFacts(size: AssistantContextSize): DossierFacts {
    return {
        version: 1,
        size,
        preferences: null,
        habits: null,
        failedSections: [],
        likes: [],
        dislikes: [],
        openSeries: [],
        recentlyFinished: [],
        dropped: [],
        rewatches: [],
        movies: [],
        typicalMovieMinutes: null,
        watchlist: [],
        watchlistTotal: 0,
        favourites: [],
        mutedSeries: [],
        followedSeries: [],
        hiddenFromContinueWatching: [],
        music: null,
        liveTv: null,
    };
}

/** Zone the hour and weekday buckets are read in (the same rule as personal stats). */
function appTimezone(): string {
    const candidate = process.env.TZ?.trim();
    if (!candidate) return 'Europe/Berlin';
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: candidate });
        return candidate;
    } catch {
        return 'Europe/Berlin';
    }
}

export function daypartOf(hour: number): Daypart {
    if (hour < 6) return 'night';
    if (hour < 12) return 'morning';
    if (hour < 18) return 'afternoon';
    return 'evening';
}

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

const episodeCode = (season: number | null, episode: number | null): string | null =>
    season === null || episode === null ? null : `S${season}E${episode}`;

/**
 * Run one section. A failure leaves the section out, is recorded in `failed`
 * (so the caller does not cache the result and the text never reads as an
 * empty user) and logs only the section name.
 */
/**
 * Sections running at once per build. Each may hold up to two connections (a
 * few run a pair of queries in parallel), so a build takes at most ~6 of the
 * pool instead of firing all ~19 queries at once; measured on prod data a
 * build stays well under a second.
 */
export const DOSSIER_SECTION_CONCURRENCY = 3;

/** One gate per build, keyed by that build's failed-section list. */
const gates = new WeakMap<string[], Gate>();

interface Gate {
    active: number;
    waiting: Array<() => void>;
}

async function acquire(gate: Gate): Promise<void> {
    if (gate.active < DOSSIER_SECTION_CONCURRENCY) {
        gate.active += 1;
        return;
    }
    // The releasing section hands its slot over directly (active stays the same).
    await new Promise<void>((resolve) => gate.waiting.push(resolve));
}

function release(gate: Gate): void {
    const next = gate.waiting.shift();
    if (next) next();
    else gate.active -= 1;
}

async function section<T>(
    failed: string[],
    name: string,
    fallback: T,
    run: () => Promise<T>,
): Promise<T> {
    let gate = gates.get(failed);
    if (!gate) {
        gate = { active: 0, waiting: [] };
        gates.set(failed, gate);
    }
    await acquire(gate);
    try {
        return await run();
    } catch (err) {
        failed.push(name);
        logger.warn('Dossier section failed', {
            section: name,
            error: err instanceof Error ? err.message : String(err),
        });
        return fallback;
    } finally {
        release(gate);
    }
}

type Sql = postgres.Sql;

interface AccessFragments {
    lib: (alias: string) => postgres.PendingQuery<postgres.Row[]>;
    age: (alias: string) => postgres.PendingQuery<postgres.Row[]>;
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

async function loadPreferences(sql: Sql, userId: UserId): Promise<DossierPreferences | null> {
    const rows = await sql<
        {
            audio_language: string | null;
            subtitle_language: string | null;
            subtitles_enabled: boolean | null;
            autoplay_next_episode: boolean | null;
            prefer_original_audio: boolean | null;
        }[]
    >`
        SELECT audio_language, subtitle_language, subtitles_enabled,
               autoplay_next_episode, prefer_original_audio
        FROM user_playback_preferences
        WHERE user_id = ${userId}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
        audioLanguage: row.audio_language,
        subtitleLanguage: row.subtitle_language,
        subtitlesEnabled: row.subtitles_enabled,
        autoplayNext: row.autoplay_next_episode,
        preferOriginalAudio: row.prefer_original_audio,
    };
}

async function loadHabits(
    sql: Sql,
    userId: UserId,
    tz: string,
    maxDevices: number,
): Promise<DossierHabits | null> {
    // Sessions carry no title, so nothing here needs the access boundary.
    const rows = await sql<
        { device: string; dow: number; hour: number; sessions: number; seconds: number }[]
    >`
        SELECT
            COALESCE(NULLIF(btrim(wh.device_name), ''), NULLIF(btrim(wh.client_name), ''), 'unknown') AS device,
            EXTRACT(DOW FROM wh.session_start_time AT TIME ZONE ${tz})::int AS dow,
            EXTRACT(HOUR FROM wh.session_start_time AT TIME ZONE ${tz})::int AS hour,
            COUNT(*)::int AS sessions,
            COALESCE(SUM(wh.actual_watch_time_seconds), 0)::int AS seconds
        FROM watch_history wh
        WHERE wh.user_id = ${userId}
          AND wh.media_type <> 'tvchannel'
          AND wh.session_start_time > now() - make_interval(days => ${DOSSIER_WINDOW_DAYS})
          AND wh.actual_watch_time_seconds >= ${MIN_SESSION_SECONDS}
        GROUP BY 1, 2, 3
    `;
    if (rows.length === 0) return null;

    const weekdaySeconds = [0, 0, 0, 0, 0, 0, 0];
    const dayparts: Record<Daypart, number> = { night: 0, morning: 0, afternoon: 0, evening: 0 };
    let sessions = 0;
    let seconds = 0;
    const perDevice = new Map<
        string,
        {
            sessions: number;
            seconds: number;
            dayparts: Record<Daypart, number>;
            weekday: number[];
        }
    >();
    for (const r of rows) {
        sessions += r.sessions;
        seconds += r.seconds;
        weekdaySeconds[r.dow] += r.seconds;
        const part = daypartOf(r.hour);
        dayparts[part] += r.sessions;
        const label = deviceLabel(r.device);
        let d = perDevice.get(label);
        if (!d) {
            d = {
                sessions: 0,
                seconds: 0,
                dayparts: { night: 0, morning: 0, afternoon: 0, evening: 0 },
                weekday: [0, 0, 0, 0, 0, 0, 0],
            };
            perDevice.set(label, d);
        }
        d.sessions += r.sessions;
        d.seconds += r.seconds;
        d.dayparts[part] += r.sessions;
        d.weekday[r.dow] += r.sessions;
    }

    const partOrder: Daypart[] = ['evening', 'afternoon', 'morning', 'night'];
    const argmax = (values: number[]): number =>
        values.reduce((best, v, i) => (v > values[best] ? i : best), 0);
    const devices = [...perDevice.entries()]
        // Stable: sessions, then minutes, then the label.
        .sort(
            (a, b) =>
                b[1].sessions - a[1].sessions ||
                b[1].seconds - a[1].seconds ||
                (a[0] < b[0] ? -1 : 1),
        )
        .slice(0, maxDevices)
        .map(([label, d]): DossierDevice => {
            const partCounts = partOrder.map((p) => d.dayparts[p]);
            return {
                label,
                sessions: d.sessions,
                minutes: Math.round(d.seconds / 60),
                daypart: partOrder[argmax(partCounts)],
                topWeekday: argmax(d.weekday),
            };
        });

    return {
        sessions,
        minutes: Math.round(seconds / 60),
        weekdayMinutes: weekdaySeconds.map((s) => Math.round(s / 60)),
        daypartSessions: dayparts,
        devices,
    };
}

async function loadRated(
    sql: Sql,
    userId: UserId,
    fx: AccessFragments,
    kind: 'like' | 'dislike',
    limit: number,
): Promise<DossierRated[]> {
    const rows = await sql<{ id: string; title: string; media_type: string; rating: number }[]>`
        SELECT mi.id::text AS id, mi.title, mi.media_type, ur.rating::int AS rating
        FROM user_ratings ur
        JOIN media_items mi ON mi.id = ur.media_id
        WHERE ur.user_id = ${userId}
          AND COALESCE(ur.skipped, false) = false
          AND mi.status = 'active'
          AND mi.media_type IN ('movie', 'tv')
          AND ${kind === 'like' ? sql`ur.rating >= ${LIKE_MIN_RATING}` : sql`ur.rating <= ${DISLIKE_MAX_RATING}`}
          ${fx.lib('mi')}
          ${fx.age('mi')}
        ORDER BY ${kind === 'like' ? sql`ur.rating DESC` : sql`ur.rating ASC`},
                 ur.updated_at DESC, mi.title ASC, mi.id ASC
        LIMIT ${limit}
    `;
    return rows.map((r) => ({
        id: r.id,
        title: r.title,
        mediaType: r.media_type === 'tv' ? 'tv' : 'movie',
        rating: r.rating,
    }));
}

interface StartedSeriesRow {
    id: string;
    title: string;
    last_day: string;
    last_season: number | null;
    last_episode: number | null;
    watched_eps: number;
    playable_eps: number;
    days_since: number;
    rating: number | null;
}

/**
 * Series the user has watched at least one regular episode of and has not
 * finished, most recently touched first. Specials (season 0) are ignored, as
 * everywhere else that models "where am I in a series".
 */
async function loadStartedSeries(
    sql: Sql,
    userId: UserId,
    fx: AccessFragments,
    tz: string,
): Promise<StartedSeriesRow[]> {
    return sql<StartedSeriesRow[]>`
        WITH ep_state AS (
            SELECT season.parent_id AS series_id, ep.season_number, ep.episode_number,
                   st.last_watched_at
            FROM user_media_state st
            JOIN media_items ep ON ep.id = st.media_id AND ep.media_type = 'episode'
            JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
            WHERE st.user_id = ${userId}
              AND st.is_watched = true
              AND st.last_watched_at IS NOT NULL
              -- Same predicate as playable_eps below: an episode that lost its file counts for neither.
              AND ep.status = 'active' AND ep.has_files = true
              AND COALESCE(ep.season_number, 1) > 0
        ), last_ep AS (
            SELECT DISTINCT ON (series_id) series_id, season_number, episode_number, last_watched_at
            FROM ep_state
            ORDER BY series_id, last_watched_at DESC, season_number DESC NULLS LAST,
                     episode_number DESC NULLS LAST
        ), counts AS (
            SELECT series_id, COUNT(*)::int AS watched_eps FROM ep_state GROUP BY series_id
        )
        SELECT
            mi.id::text AS id,
            mi.title,
            to_char(le.last_watched_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS last_day,
            le.season_number AS last_season,
            le.episode_number AS last_episode,
            c.watched_eps,
            (
                SELECT COUNT(*)::int
                FROM media_items s2
                JOIN media_items e2 ON e2.parent_id = s2.id AND e2.media_type = 'episode'
                WHERE s2.parent_id = mi.id AND s2.media_type = 'season'
                  AND e2.status = 'active' AND e2.has_files = true
                  AND COALESCE(e2.season_number, 1) > 0
            ) AS playable_eps,
            GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - le.last_watched_at)) / 86400))::int AS days_since,
            (
                SELECT ur.rating::int FROM user_ratings ur
                WHERE ur.user_id = ${userId} AND ur.media_id = mi.id
                  AND COALESCE(ur.skipped, false) = false
                LIMIT 1
            ) AS rating
        FROM last_ep le
        JOIN counts c ON c.series_id = le.series_id
        JOIN media_items mi ON mi.id = le.series_id AND mi.media_type = 'tv' AND mi.status = 'active'
        WHERE true
          ${fx.lib('mi')}
          ${fx.age('mi')}
        ORDER BY le.last_watched_at DESC, mi.id ASC
        LIMIT 300
    `;
}

async function loadRewatches(
    sql: Sql,
    userId: UserId,
    fx: AccessFragments,
    limit: number,
): Promise<DossierRewatch[]> {
    const [movies, series] = await Promise.all([
        sql<{ id: string; title: string; times: number }[]>`
            SELECT mi.id::text AS id, mi.title, st.watch_count AS times
            FROM user_media_state st
            JOIN media_items mi ON mi.id = st.media_id AND mi.media_type = 'movie' AND mi.status = 'active'
            WHERE st.user_id = ${userId} AND st.watch_count >= 2
              ${fx.lib('mi')}
              ${fx.age('mi')}
            ORDER BY st.watch_count DESC, mi.title ASC, mi.id ASC
            LIMIT ${limit}
        `,
        // A series counts as rewatched when at least three of its episodes were
        // played twice or more; the figure is the median play count of those.
        sql<{ id: string; title: string; times: number }[]>`
            SELECT mi.id::text AS id, mi.title,
                   percentile_disc(0.5) WITHIN GROUP (ORDER BY st.watch_count)::int AS times
            FROM user_media_state st
            JOIN media_items ep ON ep.id = st.media_id AND ep.media_type = 'episode'
            JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
            JOIN media_items mi ON mi.id = season.parent_id AND mi.media_type = 'tv' AND mi.status = 'active'
            WHERE st.user_id = ${userId} AND st.watch_count >= 2
              ${fx.lib('mi')}
              ${fx.age('mi')}
            GROUP BY mi.id, mi.title
            HAVING COUNT(*) >= 3
            ORDER BY 3 DESC, mi.title ASC, mi.id ASC
            LIMIT ${limit}
        `,
    ]);
    return [
        ...series.map((r): DossierRewatch => ({ ...r, mediaType: 'tv' })),
        ...movies.map((r): DossierRewatch => ({ ...r, mediaType: 'movie' })),
    ]
        .sort((a, b) => b.times - a.times || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
        .slice(0, limit);
}

async function loadMovies(
    sql: Sql,
    userId: UserId,
    fx: AccessFragments,
    tz: string,
    limit: number,
): Promise<{ movies: DossierMovie[]; typicalMinutes: number | null }> {
    const [rows, typical] = await Promise.all([
        // Movies are picked out of the user's state rows FIRST (EXISTS), so the
        // episode rows (most of them) are never joined to media_items twice.
        sql<{ id: string; title: string; day: string; finished: boolean; rating: number | null }[]>`
            WITH movie_state AS (
                SELECT st.* FROM user_media_state st
                WHERE st.user_id = ${userId}
                  AND (st.is_watched = true OR st.resume_position_ms > 0)
                  AND COALESCE(st.last_watched_at, st.last_event_at) IS NOT NULL
                  AND EXISTS (
                      SELECT 1 FROM media_items m
                      WHERE m.id = st.media_id AND m.media_type = 'movie' AND m.status = 'active'
                  )
            )
            SELECT mi.id::text AS id, mi.title,
                   to_char(COALESCE(st.last_watched_at, st.last_event_at) AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day,
                   st.is_watched AS finished,
                   (SELECT ur.rating::int FROM user_ratings ur
                     WHERE ur.user_id = st.user_id AND ur.media_id = st.media_id
                       AND COALESCE(ur.skipped, false) = false
                     LIMIT 1) AS rating
            FROM movie_state st
            JOIN media_items mi ON mi.id = st.media_id
            WHERE true
              ${fx.lib('mi')}
              ${fx.age('mi')}
            ORDER BY COALESCE(st.last_watched_at, st.last_event_at) DESC, mi.id ASC
            LIMIT ${limit}
        `,
        sql<{ minutes: number | null }[]>`
            SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY mi.runtime_seconds) / 60)::int AS minutes
            FROM user_media_state st
            JOIN media_items mi ON mi.id = st.media_id AND mi.media_type = 'movie' AND mi.status = 'active'
            WHERE st.user_id = ${userId} AND st.is_watched = true
              AND st.last_watched_at > now() - interval '365 days'
              AND mi.runtime_seconds > 0
              ${fx.lib('mi')}
              ${fx.age('mi')}
        `,
    ]);
    return { movies: rows, typicalMinutes: typical[0]?.minutes ?? null };
}

async function loadFinishedMovies(
    sql: Sql,
    userId: UserId,
    fx: AccessFragments,
    tz: string,
    limit: number,
): Promise<DossierRecentTitle[]> {
    // Walks idx_ums_last_watched_at (user_id, last_watched_at DESC) WHERE is_watched.
    return sql<DossierRecentTitle[]>`
        SELECT mi.id::text AS id, mi.title,
               to_char(st.last_watched_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day
        FROM user_media_state st
        JOIN media_items mi ON mi.id = st.media_id AND mi.media_type = 'movie' AND mi.status = 'active'
        WHERE st.user_id = ${userId}
          AND st.is_watched = true
          AND st.last_watched_at IS NOT NULL
          ${fx.lib('mi')}
          ${fx.age('mi')}
        ORDER BY st.last_watched_at DESC, mi.id ASC
        LIMIT ${limit}
    `;
}

async function loadWatchlist(
    sql: Sql,
    userId: UserId,
    fx: AccessFragments,
    limit: number,
): Promise<{ items: DossierWatchlistItem[]; total: number }> {
    const rows = await sql<{ id: string; title: string; media_type: string; total: number }[]>`
        SELECT mi.id::text AS id, mi.title, mi.media_type, COUNT(*) OVER ()::int AS total
        FROM playlists p
        JOIN playlist_items pi ON pi.playlist_id = p.id
        JOIN media_items mi ON mi.id = pi.media_id
        WHERE p.user_id = ${userId}
          AND p.playlist_type = 'watchlist'
          AND mi.status = 'active'
          AND mi.media_type IN ('movie', 'tv')
          ${fx.lib('mi')}
          ${fx.age('mi')}
        ORDER BY pi.added_at DESC NULLS LAST, pi.id DESC
        LIMIT ${limit}
    `;
    return {
        items: rows.map((r) => ({
            id: r.id,
            title: r.title,
            mediaType: r.media_type === 'tv' ? 'tv' : 'movie',
        })),
        total: rows[0]?.total ?? 0,
    };
}

async function loadFavourites(
    sql: Sql,
    userId: UserId,
    fx: AccessFragments,
    limit: number,
): Promise<DossierWatchlistItem[]> {
    const rows = await sql<{ id: string; title: string; media_type: string }[]>`
        SELECT mi.id::text AS id, mi.title, mi.media_type
        FROM user_media_state st
        JOIN media_items mi ON mi.id = st.media_id AND mi.status = 'active'
        WHERE st.user_id = ${userId}
          AND st.is_favorite = true
          AND mi.media_type IN ('movie', 'tv')
          ${fx.lib('mi')}
          ${fx.age('mi')}
        ORDER BY COALESCE(st.last_watched_at, st.last_event_at) DESC NULLS LAST, mi.title ASC, mi.id ASC
        LIMIT ${limit}
    `;
    return rows.map((r) => ({
        id: r.id,
        title: r.title,
        mediaType: r.media_type === 'tv' ? 'tv' : 'movie',
    }));
}

async function loadFlags(
    sql: Sql,
    userId: UserId,
    fx: AccessFragments,
    limit: number,
): Promise<{
    muted: DossierTitle[];
    followed: DossierTitle[];
    hidden: DossierTitle[];
}> {
    // A flag on an episode (Continue Watching hides single episodes) is read as
    // a flag on its series; the series, not the episode, passes the access filter.
    const rows = await sql<{ flag_type: string; id: string; title: string }[]>`
        SELECT f.flag_type, mi.id::text AS id, mi.title
        FROM user_media_flags f
        JOIN media_items t
          ON t.id = CASE WHEN f.target_id ~ ${UUID_PATTERN} THEN f.target_id::uuid END
         AND t.status = 'active'
        LEFT JOIN media_items se
          ON se.id = t.parent_id AND t.media_type = 'episode' AND se.media_type = 'season'
        LEFT JOIN media_items sr ON sr.id = se.parent_id AND sr.media_type = 'tv'
        JOIN media_items mi ON mi.id = COALESCE(sr.id, t.id)
        WHERE f.user_id = ${userId}
          AND f.flag_type IN ('series_excluded', 'series_episode_notifications', 'dismissed_cw')
          AND (f.expires_at IS NULL OR f.expires_at > now())
          AND mi.status = 'active'
          AND mi.media_type IN ('tv', 'movie')
          ${fx.lib('mi')}
          ${fx.age('mi')}
        ORDER BY f.created_at DESC, mi.id ASC
        LIMIT ${limit * 4}
    `;
    const pick = (flag: string): DossierTitle[] =>
        [...new Map(rows.filter((r) => r.flag_type === flag).map((r) => [r.id, r.title] as const))]
            .slice(0, limit)
            .map(([id, title]) => ({ id, title }));
    return {
        muted: pick('series_excluded'),
        followed: pick('series_episode_notifications'),
        hidden: pick('dismissed_cw'),
    };
}

async function loadMusic(
    sql: Sql,
    userId: UserId,
    fx: AccessFragments,
    tz: string,
    limit: number,
): Promise<DossierMusic | null> {
    const [artists, totals] = await Promise.all([
        sql<{ id: string; name: string; plays: number; skips: number; days: number }[]>`
            SELECT artist.id::text AS id, artist.title AS name,
                   COUNT(*) FILTER (WHERE mle.was_skipped = false)::int AS plays,
                   COUNT(*) FILTER (WHERE mle.was_skipped = true)::int AS skips,
                   COUNT(DISTINCT (mle.created_at AT TIME ZONE ${tz})::date)::int AS days
            FROM music_listen_events mle
            JOIN media_items mi ON mi.id = mle.track_id AND mi.media_type = 'track' AND mi.status = 'active'
            JOIN media_items album ON album.id = mi.parent_id AND album.media_type = 'album'
            JOIN media_items artist
              ON artist.id = album.parent_id AND artist.media_type = 'artist'
             AND artist.status = 'active' AND NOT artist.is_various_artists
            WHERE mle.user_id = ${userId}
              AND mle.duration_ms > 0
              AND mle.created_at > now() - make_interval(days => ${DOSSIER_WINDOW_DAYS})
              ${fx.lib('mi')}
              ${fx.age('mi')}
              ${fx.lib('artist')}
              ${fx.age('artist')}
            GROUP BY artist.id, artist.title
            ORDER BY plays DESC, days DESC, artist.title ASC, artist.id ASC
            LIMIT ${limit}
        `,
        sql<{ plays: number; skips: number }[]>`
            SELECT COUNT(*) FILTER (WHERE mle.was_skipped = false)::int AS plays,
                   COUNT(*) FILTER (WHERE mle.was_skipped = true)::int AS skips
            FROM music_listen_events mle
            JOIN media_items mi ON mi.id = mle.track_id AND mi.media_type = 'track' AND mi.status = 'active'
            WHERE mle.user_id = ${userId}
              AND mle.duration_ms > 0
              AND mle.created_at > now() - make_interval(days => ${DOSSIER_WINDOW_DAYS})
              ${fx.lib('mi')}
              ${fx.age('mi')}
        `,
    ]);
    const plays = totals[0]?.plays ?? 0;
    const skips = totals[0]?.skips ?? 0;
    if (artists.length === 0 && plays + skips === 0) return null;
    return {
        artists: artists.map((a) => ({
            id: a.id,
            name: a.name,
            plays: a.plays,
            skips: a.skips,
            activeDays: a.days,
        })),
        plays,
        skips,
    };
}

async function loadLiveTv(
    sql: Sql,
    userId: UserId,
    fx: AccessFragments,
    tz: string,
    limit: number,
): Promise<DossierChannel[]> {
    const rows = await sql<
        { id: string; name: string; dow: number; hour: number; views: number }[]
    >`
        WITH watched AS (
            SELECT lc.id AS channel_id,
                   COALESCE(lc.admin_display_name, mi.title) AS name,
                   h.watched_at
            FROM livetv_channel_watch_history h
            JOIN livetv_channels lc ON lc.id = h.channel_id
            JOIN media_items mi ON mi.id = lc.id
            LEFT JOIN livetv_categories cat ON cat.id = lc.category_id
            WHERE h.user_id = ${userId}
              AND h.watched_at > now() - make_interval(days => ${DOSSIER_WINDOW_DAYS})
              AND lc.is_visible = true
              AND (lc.category_id IS NULL OR cat.is_visible = true)
              ${fx.lib('mi')}
              ${fx.age('mi')}
        ), top_channels AS (
            SELECT channel_id, MIN(name) AS name, COUNT(*)::int AS total
            FROM watched
            GROUP BY channel_id
            ORDER BY total DESC, MIN(name) ASC, channel_id ASC
            LIMIT ${limit}
        )
        SELECT tc.channel_id::text AS id, tc.name,
               EXTRACT(DOW FROM w.watched_at AT TIME ZONE ${tz})::int AS dow,
               EXTRACT(HOUR FROM w.watched_at AT TIME ZONE ${tz})::int AS hour,
               COUNT(*)::int AS views
        FROM top_channels tc
        JOIN watched w ON w.channel_id = tc.channel_id
        GROUP BY tc.channel_id, tc.name, 3, 4
    `;
    const byChannel = new Map<string, DossierChannel & { best: number }>();
    for (const r of rows) {
        let c = byChannel.get(r.id);
        if (!c) {
            c = { id: r.id, name: r.name, views: 0, topSlot: null, best: 0 };
            byChannel.set(r.id, c);
        }
        c.views += r.views;
        // Ties go to the earlier weekday, then the earlier hour.
        const better =
            r.views > c.best ||
            (r.views === c.best &&
                c.topSlot !== null &&
                (r.dow < c.topSlot.weekday ||
                    (r.dow === c.topSlot.weekday && r.hour < c.topSlot.hour)));
        if (better) {
            c.best = r.views;
            c.topSlot = { weekday: r.dow, hour: r.hour };
        }
    }
    return [...byChannel.values()]
        .sort((a, b) => b.views - a.views || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map((c): DossierChannel => ({
            id: c.id,
            name: c.name,
            views: c.views,
            topSlot: c.topSlot,
        }));
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * Compute the dossier facts for one user. The compact size computes only the
 * sections the compact text shows (profile, likes, open series, music, Live
 * TV); the large size computes every section.
 */
export async function computeDossierFacts(
    sql: Sql,
    userId: UserId,
    accessCtx: SearchAccessContext,
    size: AssistantContextSize,
): Promise<DossierFacts> {
    const facts = emptyDossierFacts(size);
    const failed = facts.failedSections;
    const access = searchAccessBoundary(accessCtx);
    // Nothing the caller may see: nothing to say, and no round trip.
    if (deniesEverything(access)) return facts;

    const limits = DOSSIER_LIMITS[size];
    const tz = appTimezone();
    const fx: AccessFragments = {
        lib: (alias) => buildLibraryAccessFilter(sql, access.library, alias),
        age: (alias) => buildAgeRatingFilter(sql, access.age, alias),
    };

    // QUERY BUDGET per build (the calendar is read once, never per series):
    //   compact: preferences 1, habits 1, likes 1, dislikes 1, started series 1,
    //            music 2, Live TV 1, finished movies 1, next airings 2-3  => 11-12
    //   large:   the same + rewatches 2, movies 2, watchlist 1, favourites 1, flags 1 => 18-19
    // Before: + 4-6 queries for EVERY open series (6 compact, 25 large), each
    // re-reading the whole 90-day calendar: ~45 compact, ~165 large.
    const [preferences, habits, likes, dislikes, started, music, liveTv, finishedMovies] =
        await Promise.all([
            section(failed, 'preferences', null, () => loadPreferences(sql, userId)),
            section(failed, 'habits', null, () => loadHabits(sql, userId, tz, limits.short)),
            section(failed, 'likes', [], () => loadRated(sql, userId, fx, 'like', limits.titles)),
            section(failed, 'dislikes', [], () =>
                loadRated(sql, userId, fx, 'dislike', limits.extended ? limits.titles : 6),
            ),
            section(failed, 'started-series', [], () => loadStartedSeries(sql, userId, fx, tz)),
            section(failed, 'music', null, () => loadMusic(sql, userId, fx, tz, limits.short)),
            accessCtx.liveTvAllowed
                ? section<DossierChannel[] | null>(failed, 'live-tv', null, () =>
                      loadLiveTv(sql, userId, fx, tz, limits.short),
                  )
                : Promise.resolve(null),
            section(failed, 'finished-movies', [] as DossierRecentTitle[], () =>
                loadFinishedMovies(sql, userId, fx, tz, RECENTLY_FINISHED_LIMIT),
            ),
        ]);
    facts.preferences = preferences;
    facts.habits = habits;
    facts.likes = likes;
    facts.dislikes = dislikes;
    facts.music = music;
    facts.liveTv = liveTv;

    // Open: touched within the window and not finished. Dropped: the same, but
    // untouched for longer. A series with every playable episode watched is done.
    const unfinished = started.filter((s) => s.playable_eps > s.watched_eps);
    const open = unfinished
        .filter((s) => s.days_since <= DOSSIER_DROPPED_AFTER_DAYS)
        .slice(0, limits.titles)
        .map((s): DossierOpenSeries => ({
            id: s.id,
            title: s.title,
            lastEpisode: episodeCode(s.last_season, s.last_episode),
            lastWatchedDay: s.last_day,
            episodesLeft: Math.max(0, s.playable_eps - s.watched_eps),
            nextAirDay: null,
            nextAirEpisode: null,
        }));
    const airings = await section(
        failed,
        'open-series-airing',
        new Map<
            string,
            { date: string; seasonNumber: number | null; episodeNumber: number | null }
        >(),
        () =>
            listNextAiringForSeries(sql, {
                userId,
                access,
                seriesIds: open.map((o) => o.id),
                includeMonitored: calendarIncludesMonitored(access),
            }),
    );
    for (const entry of open) {
        const next = airings.get(entry.id);
        if (next) {
            entry.nextAirDay = next.date;
            entry.nextAirEpisode = episodeCode(next.seasonNumber, next.episodeNumber);
        }
    }
    facts.openSeries = open;
    facts.recentlyFinished = [
        ...finishedMovies,
        ...started
            .filter((s) => s.playable_eps > 0 && s.playable_eps <= s.watched_eps)
            .map((s): DossierRecentTitle => ({ id: s.id, title: s.title, day: s.last_day })),
    ]
        .sort(
            (a, b) =>
                (a.day < b.day ? 1 : a.day > b.day ? -1 : 0) ||
                (a.title < b.title ? -1 : a.title > b.title ? 1 : 0) ||
                (a.id < b.id ? -1 : 1),
        )
        .slice(0, RECENTLY_FINISHED_LIMIT);

    if (!limits.extended) return facts;

    facts.dropped = unfinished
        .filter((s) => s.days_since > DOSSIER_DROPPED_AFTER_DAYS)
        .slice(0, limits.titles)
        .map((s): DossierDropped => ({
            id: s.id,
            title: s.title,
            lastEpisode: episodeCode(s.last_season, s.last_episode),
            lastWatchedDay: s.last_day,
            episodesWatched: s.watched_eps,
            rating: s.rating,
        }));

    const [rewatches, movies, watchlist, favourites, flags] = await Promise.all([
        section(failed, 'rewatches', [], () => loadRewatches(sql, userId, fx, limits.titles)),
        section(failed, 'movies', { movies: [], typicalMinutes: null }, () =>
            loadMovies(sql, userId, fx, tz, 10),
        ),
        section(failed, 'watchlist', { items: [], total: 0 }, () =>
            loadWatchlist(sql, userId, fx, limits.titles),
        ),
        section(failed, 'favourites', [], () => loadFavourites(sql, userId, fx, limits.titles)),
        section(failed, 'flags', { muted: [], followed: [], hidden: [] }, () =>
            loadFlags(sql, userId, fx, limits.titles),
        ),
    ]);
    facts.rewatches = rewatches;
    facts.movies = movies.movies;
    facts.typicalMovieMinutes = movies.typicalMinutes;
    facts.watchlist = watchlist.items;
    facts.watchlistTotal = watchlist.total;
    facts.favourites = favourites;
    facts.mutedSeries = flags.muted;
    facts.followedSeries = flags.followed;
    facts.hiddenFromContinueWatching = flags.hidden;
    return facts;
}

/**
 * Played in the last 24 hours, as two arms that match the partial indexes of
 * user_media_state: finished plays walk idx_ums_last_watched_at (is_watched),
 * unfinished ones idx_ums_last_event_at (resume_position_ms > 0, not watched).
 * `GREATEST(last_watched_at, last_event_at) > …` could use neither.
 */
const recentPlayArms = (sql: Sql): postgres.PendingQuery<postgres.Row[]> => sql`(
    (st.is_watched = true AND st.last_watched_at > now() - interval '24 hours')
    OR (st.is_watched = false AND st.resume_position_ms > 0
        AND st.last_event_at > now() - interval '24 hours')
)`;

/**
 * What the user played in the last 24 hours (at most `limit` titles, newest
 * first), through the same access boundary. This changes after every play, so
 * it goes next to the question, never into the cached dossier.
 */
export async function loadRecentPlays(
    sql: Sql,
    userId: UserId,
    accessCtx: SearchAccessContext,
    limit = 10,
): Promise<RecentPlay[]> {
    const access = searchAccessBoundary(accessCtx);
    if (deniesEverything(access)) return [];
    const fx: AccessFragments = {
        lib: (alias) => buildLibraryAccessFilter(sql, access.library, alias),
        age: (alias) => buildAgeRatingFilter(sql, access.age, alias),
    };
    const [movies, episodes] = await Promise.all([
        sql<{ id: string; title: string; played_at: Date }[]>`
            SELECT mi.id, mi.title, GREATEST(st.last_watched_at, st.last_event_at) AS played_at
            FROM user_media_state st
            JOIN media_items mi ON mi.id = st.media_id AND mi.media_type = 'movie' AND mi.status = 'active'
            WHERE st.user_id = ${userId}
              AND ${recentPlayArms(sql)}
              ${fx.lib('mi')}
              ${fx.age('mi')}
            ORDER BY played_at DESC, mi.id ASC
            LIMIT ${limit}
        `,
        // Episodes are judged by their series, like everywhere else.
        sql<
            {
                id: string;
                title: string;
                season: number | null;
                episode: number | null;
                played_at: Date;
            }[]
        >`
            SELECT series.id, series.title, ep.season_number AS season, ep.episode_number AS episode,
                   GREATEST(st.last_watched_at, st.last_event_at) AS played_at
            FROM user_media_state st
            JOIN media_items ep ON ep.id = st.media_id AND ep.media_type = 'episode'
            JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
            JOIN media_items series ON series.id = season.parent_id AND series.media_type = 'tv' AND series.status = 'active'
            WHERE st.user_id = ${userId}
              AND ${recentPlayArms(sql)}
              ${fx.lib('series')}
              ${fx.age('series')}
            ORDER BY played_at DESC, ep.id ASC
            LIMIT ${limit}
        `,
    ]);
    return [
        ...movies.map((m) => ({
            at: m.played_at,
            id: m.id,
            kind: 'movie' as const,
            title: m.title,
            episode: null as string | null,
        })),
        ...episodes.map((e) => ({
            at: e.played_at,
            id: e.id,
            kind: 'series' as const,
            title: e.title,
            episode: episodeCode(e.season, e.episode),
        })),
    ]
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, limit)
        .map(({ id, kind, title, episode }) => ({ id, kind, title, episode }));
}

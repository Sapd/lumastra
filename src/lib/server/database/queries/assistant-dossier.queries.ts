// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `user_assistant_dossier`: the part of the assistant's per-user knowledge that
 * cannot be recomputed (the off switch, the sections and lines the user deleted).
 * Every function takes the user id from the caller's session; there is no query
 * across users. A missing row means the defaults: on, nothing hidden.
 *
 * The read side of the taste dossier (`assistant-dossier/facts.ts`) is here too:
 * one statement per function, returning raw rows. The access-boundary fragments
 * come in from the caller; the shaping stays in `facts.ts`.
 *
 * @module queries/assistant-dossier
 */

import { buildLibraryAccessFilter } from './builders/library-access.builder.js';
import { buildAgeRatingFilter } from './builders/age-rating.builder.js';
import type { MediaAccessBoundary } from './builders/media-access-boundary.js';
import type postgres from 'postgres';

/** Most single lines one user can delete; a bound on the row, not a product limit. */
export const MAX_HIDDEN_ITEMS = 1_000;

export interface DossierSettings {
    disabled: boolean;
    hiddenSections: string[];
    hiddenItems: string[];
    /** The model-written taste note (see `assistant-dossier/narrative.ts`), null when none. */
    narrative: string | null;
    /** When the note was written; null without one. */
    narrativeBuiltAt: Date | null;
    /** Epoch ms of the last change, 0 without a row: part of the dossier cache key. */
    version: number;
}

export const DEFAULT_DOSSIER_SETTINGS: DossierSettings = {
    disabled: false,
    hiddenSections: [],
    hiddenItems: [],
    narrative: null,
    narrativeBuiltAt: null,
    version: 0,
};

interface Row {
    disabled: boolean;
    sections: unknown;
    items: unknown;
    narrative: string | null;
    narrative_built_at: Date | null;
    version: string;
}

const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

export async function getDossierSettings(
    sql: postgres.Sql,
    userId: string,
): Promise<DossierSettings> {
    const rows = await sql<Row[]>`
        SELECT disabled,
               hidden->'sections' AS sections,
               hidden->'items' AS items,
               narrative,
               narrative_built_at,
               (extract(epoch FROM updated_at) * 1000)::bigint::text AS version
          FROM user_assistant_dossier
         WHERE user_id = ${userId}::uuid
    `;
    const row = rows[0];
    if (!row) return { ...DEFAULT_DOSSIER_SETTINGS };
    return {
        disabled: row.disabled === true,
        hiddenSections: strings(row.sections),
        hiddenItems: strings(row.items),
        narrative: row.narrative,
        narrativeBuiltAt: row.narrative_built_at,
        version: Number(row.version),
    };
}

/** Switch the assistant's use of this knowledge off or on. Keeps the deleted lines. */
export async function setDossierDisabled(
    sql: postgres.Sql,
    userId: string,
    disabled: boolean,
): Promise<void> {
    await sql`
        INSERT INTO user_assistant_dossier (user_id, disabled)
        VALUES (${userId}::uuid, ${disabled})
        ON CONFLICT (user_id) DO UPDATE
           SET disabled = EXCLUDED.disabled, updated_at = now()
    `;
}

/** Delete a whole section from what the assistant reads. Idempotent. */
export async function hideDossierSection(
    sql: postgres.Sql,
    userId: string,
    section: string,
): Promise<void> {
    await sql`
        INSERT INTO user_assistant_dossier (user_id, hidden)
        VALUES (${userId}::uuid, jsonb_build_object(
            'sections', jsonb_build_array(${section}::text), 'items', '[]'::jsonb))
        ON CONFLICT (user_id) DO UPDATE
           SET hidden = jsonb_set(
                   user_assistant_dossier.hidden, '{sections}',
                   CASE WHEN jsonb_exists(user_assistant_dossier.hidden->'sections', ${section}::text)
                        THEN user_assistant_dossier.hidden->'sections'
                        ELSE user_assistant_dossier.hidden->'sections' || to_jsonb(${section}::text)
                   END),
               updated_at = now()
    `;
}

/**
 * Delete one line (by its stable key). Idempotent. Returns false when the list
 * is full (MAX_HIDDEN_ITEMS) and the key could not be added.
 */
export async function hideDossierItem(
    sql: postgres.Sql,
    userId: string,
    itemKey: string,
): Promise<boolean> {
    const rows = await sql<{ ok: boolean }[]>`
        INSERT INTO user_assistant_dossier (user_id, hidden)
        VALUES (${userId}::uuid, jsonb_build_object(
            'sections', '[]'::jsonb, 'items', jsonb_build_array(${itemKey}::text)))
        ON CONFLICT (user_id) DO UPDATE
           SET hidden = jsonb_set(
                   user_assistant_dossier.hidden, '{items}',
                   CASE WHEN jsonb_exists(user_assistant_dossier.hidden->'items', ${itemKey}::text)
                          OR jsonb_array_length(user_assistant_dossier.hidden->'items') >= ${MAX_HIDDEN_ITEMS}
                        THEN user_assistant_dossier.hidden->'items'
                        ELSE user_assistant_dossier.hidden->'items' || to_jsonb(${itemKey}::text)
                   END),
               updated_at = now()
        RETURNING jsonb_exists(hidden->'items', ${itemKey}::text) AS ok
    `;
    return rows[0]?.ok === true;
}

/** Bring back every deleted section and line. */
export async function restoreDossierHidden(sql: postgres.Sql, userId: string): Promise<void> {
    await sql`
        UPDATE user_assistant_dossier
           SET hidden = '{"sections":[],"items":[]}'::jsonb, updated_at = now()
         WHERE user_id = ${userId}::uuid
    `;
}

/**
 * Store a written narrative, only when the user's settings are still the ones
 * the generation started from (`expectedVersion`, 0 = there was no row): a
 * switch-off, a deleted section or "forget everything" while the model was
 * writing must win over the late result. Returns whether it was stored.
 */
export async function setDossierNarrative(
    sql: postgres.Sql,
    userId: string,
    narrative: string,
    expectedVersion: number,
): Promise<boolean> {
    if (expectedVersion === 0) {
        const rows = await sql<{ user_id: string }[]>`
            INSERT INTO user_assistant_dossier (user_id, narrative, narrative_built_at)
            VALUES (${userId}::uuid, ${narrative}, now())
            ON CONFLICT (user_id) DO NOTHING
            RETURNING user_id
        `;
        return rows.length > 0;
    }
    const rows = await sql<{ user_id: string }[]>`
        UPDATE user_assistant_dossier
           SET narrative = ${narrative}, narrative_built_at = now(), updated_at = now()
         WHERE user_id = ${userId}::uuid
           AND (extract(epoch FROM updated_at) * 1000)::bigint = ${String(expectedVersion)}::bigint
           AND disabled = false
           AND NOT jsonb_exists(hidden->'sections', 'narrative')
        RETURNING user_id
    `;
    return rows.length > 0;
}

/** Remove the stored narrative (deleted section, "write it again"). Idempotent. */
export async function clearDossierNarrative(sql: postgres.Sql, userId: string): Promise<void> {
    await sql`
        UPDATE user_assistant_dossier
           SET narrative = NULL, narrative_built_at = NULL, updated_at = now()
         WHERE user_id = ${userId}::uuid AND narrative IS NOT NULL
    `;
}

/** "Forget everything": the row goes (defaults apply again). */
export async function deleteDossierSettings(sql: postgres.Sql, userId: string): Promise<void> {
    await sql`DELETE FROM user_assistant_dossier WHERE user_id = ${userId}::uuid`;
}

// ---------------------------------------------------------------------------
// Taste dossier facts (assistant-dossier/facts.ts)
// ---------------------------------------------------------------------------

/**
 * The access-boundary fragments the caller builds (library groups and age
 * ceiling). Passed in, so the boundary builders stay in facts.ts; the SQL
 * interpolates them unchanged.
 */
export interface DossierAccessFragments {
    lib: (alias: string) => postgres.PendingQuery<postgres.Row[]>;
    age: (alias: string) => postgres.PendingQuery<postgres.Row[]>;
}

/**
 * The caller's library groups and age limit as SQL fragments, for every
 * dossier query that reads titles. Built here, next to the queries, so the
 * access check sits in the same module as the SQL it guards.
 */
export function dossierAccessFragments(
    sql: postgres.Sql,
    access: MediaAccessBoundary,
): DossierAccessFragments {
    return {
        lib: (alias) => buildLibraryAccessFilter(sql, access.library, alias),
        age: (alias) => buildAgeRatingFilter(sql, access.age, alias),
    };
}

/** Pattern a flag's target_id must match before it is cast to uuid. */
const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

/** The playback preferences row (at most one per user). */
export interface DossierPreferenceRow {
    audio_language: string | null;
    subtitle_language: string | null;
    subtitles_enabled: boolean | null;
    autoplay_next_episode: boolean | null;
    prefer_original_audio: boolean | null;
}

/** Sessions per device, weekday and hour. Sessions carry no title. */
export interface DossierHabitRow {
    device: string;
    dow: number;
    hour: number;
    sessions: number;
    seconds: number;
}

export interface DossierRatedRow {
    id: string;
    title: string;
    media_type: string;
    rating: number;
}

export interface DossierStartedSeriesRow {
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

/** A movie or series with its play count (rewatches). */
export interface DossierRewatchRow {
    id: string;
    title: string;
    times: number;
}

export interface DossierMovieRow {
    id: string;
    title: string;
    day: string;
    finished: boolean;
    rating: number | null;
}

export interface DossierTypicalRuntimeRow {
    minutes: number | null;
}

/** A title with the local day it was last played. */
export interface DossierDayTitleRow {
    id: string;
    title: string;
    day: string;
}

export interface DossierWatchlistRow {
    id: string;
    title: string;
    media_type: string;
    /** Watchlist items before the LIMIT (window count). */
    total: number;
}

export interface DossierMediaRow {
    id: string;
    title: string;
    media_type: string;
}

export interface DossierFlagRow {
    flag_type: string;
    id: string;
    title: string;
}

export interface DossierMusicArtistRow {
    id: string;
    name: string;
    plays: number;
    skips: number;
    days: number;
}

export interface DossierMusicTotalsRow {
    plays: number;
    skips: number;
}

export interface DossierLiveTvRow {
    id: string;
    name: string;
    dow: number;
    hour: number;
    views: number;
}

export interface DossierRecentMovieRow {
    id: string;
    title: string;
    played_at: Date;
}

export interface DossierRecentEpisodeRow {
    id: string;
    title: string;
    season: number | null;
    episode: number | null;
    played_at: Date;
}

export async function queryDossierPreferenceRows(
    sql: postgres.Sql,
    userId: string,
): Promise<DossierPreferenceRow[]> {
    return sql<DossierPreferenceRow[]>`
        SELECT audio_language, subtitle_language, subtitles_enabled,
               autoplay_next_episode, prefer_original_audio
        FROM user_playback_preferences
        WHERE user_id = ${userId}
    `;
}

export async function queryDossierHabitRows(
    sql: postgres.Sql,
    userId: string,
    tz: string,
    windowDays: number,
    minSessionSeconds: number,
): Promise<DossierHabitRow[]> {
    return sql<DossierHabitRow[]>`
        SELECT
            COALESCE(NULLIF(btrim(wh.device_name), ''), NULLIF(btrim(wh.client_name), ''), 'unknown') AS device,
            EXTRACT(DOW FROM wh.session_start_time AT TIME ZONE ${tz})::int AS dow,
            EXTRACT(HOUR FROM wh.session_start_time AT TIME ZONE ${tz})::int AS hour,
            COUNT(*)::int AS sessions,
            COALESCE(SUM(wh.actual_watch_time_seconds), 0)::int AS seconds
        FROM watch_history wh
        WHERE wh.user_id = ${userId}
          AND wh.media_type <> 'tvchannel'
          AND wh.session_start_time > now() - make_interval(days => ${windowDays})
          AND wh.actual_watch_time_seconds >= ${minSessionSeconds}
        GROUP BY 1, 2, 3
    `;
}

export async function queryDossierRatedRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    kind: 'like' | 'dislike',
    limit: number,
    ratingBounds: { like: number; dislike: number },
): Promise<DossierRatedRow[]> {
    // access boundary is the caller's `fx` (facts.ts); `has_files` is not added here, the SQL is moved verbatim and the behaviour is unchanged
    // eslint-disable-next-line callback-safety/require-has-files-with-active-status -- taste data: the user's own ratings/list/history include titles without files on purpose; never shown as playable cards
    return sql<DossierRatedRow[]>`
        SELECT mi.id::text AS id, mi.title, mi.media_type, ur.rating::int AS rating
        FROM user_ratings ur
        JOIN media_items mi ON mi.id = ur.media_id
        WHERE ur.user_id = ${userId}
          AND COALESCE(ur.skipped, false) = false
          AND mi.status = 'active'
          AND mi.media_type IN ('movie', 'tv')
          AND ${kind === 'like' ? sql`ur.rating >= ${ratingBounds.like}` : sql`ur.rating <= ${ratingBounds.dislike}`}
          ${fx.lib('mi')}
          ${fx.age('mi')}
        ORDER BY ${kind === 'like' ? sql`ur.rating DESC` : sql`ur.rating ASC`},
                 ur.updated_at DESC, mi.title ASC, mi.id ASC
        LIMIT ${limit}
    `;
}

export async function queryDossierStartedSeriesRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    tz: string,
): Promise<DossierStartedSeriesRow[]> {
    // access boundary is the caller's `fx` (facts.ts applies the library and age filters to this alias); SQL moved verbatim
    return sql<DossierStartedSeriesRow[]>`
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

export async function queryDossierRewatchMovieRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    limit: number,
): Promise<DossierRewatchRow[]> {
    // access boundary is the caller's `fx` (facts.ts); `has_files` is not added here, the SQL is moved verbatim and the behaviour is unchanged
    // eslint-disable-next-line callback-safety/require-has-files-with-active-status -- taste data: the user's own ratings/list/history include titles without files on purpose; never shown as playable cards
    return sql<DossierRewatchRow[]>`
            SELECT mi.id::text AS id, mi.title, st.watch_count AS times
            FROM user_media_state st
            JOIN media_items mi ON mi.id = st.media_id AND mi.media_type = 'movie' AND mi.status = 'active'
            WHERE st.user_id = ${userId} AND st.watch_count >= 2
              ${fx.lib('mi')}
              ${fx.age('mi')}
            ORDER BY st.watch_count DESC, mi.title ASC, mi.id ASC
            LIMIT ${limit}
    `;
}

export async function queryDossierRewatchSeriesRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    limit: number,
): Promise<DossierRewatchRow[]> {
    // A series counts as rewatched when at least three of its episodes were
    // played twice or more; the figure is the median play count of those.
    // access boundary is the caller's `fx` (facts.ts applies the library and age filters to this alias); SQL moved verbatim
    return sql<DossierRewatchRow[]>`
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
    `;
}

export async function queryDossierMovieRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    tz: string,
    limit: number,
): Promise<DossierMovieRow[]> {
    // Movies are picked out of the user's state rows FIRST (EXISTS), so the
    // episode rows (most of them) are never joined to media_items twice.
    // access boundary is the caller's `fx` (facts.ts); `has_files` is not added here, the SQL is moved verbatim and the behaviour is unchanged
    // eslint-disable-next-line callback-safety/require-has-files-with-active-status -- taste data: the user's own ratings/list/history include titles without files on purpose; never shown as playable cards
    return sql<DossierMovieRow[]>`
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
    `;
}

export async function queryDossierTypicalMovieMinutesRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
): Promise<DossierTypicalRuntimeRow[]> {
    // access boundary is the caller's `fx` (facts.ts); `has_files` is not added here, the SQL is moved verbatim and the behaviour is unchanged
    // eslint-disable-next-line callback-safety/require-has-files-with-active-status -- taste data: the user's own ratings/list/history include titles without files on purpose; never shown as playable cards
    return sql<DossierTypicalRuntimeRow[]>`
            SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY mi.runtime_seconds) / 60)::int AS minutes
            FROM user_media_state st
            JOIN media_items mi ON mi.id = st.media_id AND mi.media_type = 'movie' AND mi.status = 'active'
            WHERE st.user_id = ${userId} AND st.is_watched = true
              AND st.last_watched_at > now() - interval '365 days'
              AND mi.runtime_seconds > 0
              ${fx.lib('mi')}
              ${fx.age('mi')}
    `;
}

export async function queryDossierFinishedMovieRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    tz: string,
    limit: number,
): Promise<DossierDayTitleRow[]> {
    // access boundary is the caller's `fx` (facts.ts); `has_files` is not added here, the SQL is moved verbatim and the behaviour is unchanged
    // eslint-disable-next-line callback-safety/require-has-files-with-active-status -- taste data: the user's own ratings/list/history include titles without files on purpose; never shown as playable cards
    return sql<DossierDayTitleRow[]>`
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

export async function queryDossierWatchlistRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    limit: number,
): Promise<DossierWatchlistRow[]> {
    // access boundary is the caller's `fx` (facts.ts); `has_files` is not added here, the SQL is moved verbatim and the behaviour is unchanged
    // eslint-disable-next-line callback-safety/require-has-files-with-active-status -- taste data: the user's own ratings/list/history include titles without files on purpose; never shown as playable cards
    return sql<DossierWatchlistRow[]>`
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
}

export async function queryDossierFavouriteRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    limit: number,
): Promise<DossierMediaRow[]> {
    // access boundary is the caller's `fx` (facts.ts); `has_files` is not added here, the SQL is moved verbatim and the behaviour is unchanged
    // eslint-disable-next-line callback-safety/require-has-files-with-active-status -- taste data: the user's own ratings/list/history include titles without files on purpose; never shown as playable cards
    return sql<DossierMediaRow[]>`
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
}

export async function queryDossierFlagRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    limit: number,
): Promise<DossierFlagRow[]> {
    // access boundary is the caller's `fx` (facts.ts); `has_files` is not added here, the SQL is moved verbatim and the behaviour is unchanged
    // eslint-disable-next-line callback-safety/require-has-files-with-active-status -- taste data: the user's own ratings/list/history include titles without files on purpose; never shown as playable cards
    return sql<DossierFlagRow[]>`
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
}

export async function queryDossierMusicArtistRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    tz: string,
    windowDays: number,
    limit: number,
): Promise<DossierMusicArtistRow[]> {
    // access boundary is the caller's `fx` (facts.ts applies the library and age filters to this alias); SQL moved verbatim
    return sql<DossierMusicArtistRow[]>`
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
              AND mle.created_at > now() - make_interval(days => ${windowDays})
              ${fx.lib('mi')}
              ${fx.age('mi')}
              ${fx.lib('artist')}
              ${fx.age('artist')}
            GROUP BY artist.id, artist.title
            ORDER BY plays DESC, days DESC, artist.title ASC, artist.id ASC
            LIMIT ${limit}
    `;
}

export async function queryDossierMusicTotalRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    windowDays: number,
): Promise<DossierMusicTotalsRow[]> {
    // access boundary is the caller's `fx` (facts.ts applies the library and age filters to this alias); SQL moved verbatim
    return sql<DossierMusicTotalsRow[]>`
            SELECT COUNT(*) FILTER (WHERE mle.was_skipped = false)::int AS plays,
                   COUNT(*) FILTER (WHERE mle.was_skipped = true)::int AS skips
            FROM music_listen_events mle
            JOIN media_items mi ON mi.id = mle.track_id AND mi.media_type = 'track' AND mi.status = 'active'
            WHERE mle.user_id = ${userId}
              AND mle.duration_ms > 0
              AND mle.created_at > now() - make_interval(days => ${windowDays})
              ${fx.lib('mi')}
              ${fx.age('mi')}
    `;
}

export async function queryDossierLiveTvRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    tz: string,
    windowDays: number,
    limit: number,
): Promise<DossierLiveTvRow[]> {
    // access boundary is the caller's `fx` (facts.ts applies the library and age filters to this alias); SQL moved verbatim
    return sql<DossierLiveTvRow[]>`
        WITH watched AS (
            SELECT lc.id AS channel_id,
                   COALESCE(lc.admin_display_name, mi.title) AS name,
                   h.watched_at
            FROM livetv_channel_watch_history h
            JOIN livetv_channels lc ON lc.id = h.channel_id
            JOIN media_items mi ON mi.id = lc.id
            LEFT JOIN livetv_categories cat ON cat.id = lc.category_id
            WHERE h.user_id = ${userId}
              AND h.watched_at > now() - make_interval(days => ${windowDays})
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
}

/**
 * Played in the last 24 hours, as two arms that match the partial indexes of
 * user_media_state: finished plays walk idx_ums_last_watched_at (is_watched),
 * unfinished ones idx_ums_last_event_at (resume_position_ms > 0, not watched).
 * `GREATEST(last_watched_at, last_event_at) > …` could use neither.
 */
const recentPlayArms = (sql: postgres.Sql): postgres.PendingQuery<postgres.Row[]> => sql`(
    (st.is_watched = true AND st.last_watched_at > now() - interval '24 hours')
    OR (st.is_watched = false AND st.resume_position_ms > 0
        AND st.last_event_at > now() - interval '24 hours')
)`;

export async function queryRecentMoviePlayRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    limit: number,
): Promise<DossierRecentMovieRow[]> {
    // access boundary is the caller's `fx` (facts.ts); `has_files` is not added here, the SQL is moved verbatim and the behaviour is unchanged
    // eslint-disable-next-line callback-safety/require-has-files-with-active-status -- taste data: the user's own ratings/list/history include titles without files on purpose; never shown as playable cards
    return sql<DossierRecentMovieRow[]>`
            SELECT mi.id, mi.title, GREATEST(st.last_watched_at, st.last_event_at) AS played_at
            FROM user_media_state st
            JOIN media_items mi ON mi.id = st.media_id AND mi.media_type = 'movie' AND mi.status = 'active'
            WHERE st.user_id = ${userId}
              AND ${recentPlayArms(sql)}
              ${fx.lib('mi')}
              ${fx.age('mi')}
            ORDER BY played_at DESC, mi.id ASC
            LIMIT ${limit}
    `;
}

export async function queryRecentEpisodePlayRows(
    sql: postgres.Sql,
    userId: string,
    fx: DossierAccessFragments,
    limit: number,
): Promise<DossierRecentEpisodeRow[]> {
    // access boundary is the caller's `fx` (facts.ts applies the library and age filters to this alias); SQL moved verbatim
    return sql<DossierRecentEpisodeRow[]>`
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
    `;
}

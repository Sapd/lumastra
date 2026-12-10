// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Queries behind `series-preference.service.ts`: the stored follow / mute flags
 * of one (user, series) pair, and the paged lists of a user's choices.
 *
 * Both flags live in `user_media_flags`:
 *   - follow: `series_episode_notifications`, `target_type = 'series'`, the
 *     catalog uuid as `target_id`.
 *   - mute: `series_excluded`, keyed by the catalog uuid (`target_type =
 *     'series'`) OR by `tv:<tmdb id>` (`target_type = 'tmdb_tv'`) when the
 *     mute was made on a row that was not in the catalog yet. The TMDB key
 *     resolves to the series through `external_ids`.
 *
 * `target_id` is compared as TEXT, never cast to uuid in a predicate:
 * `user_media_flags` holds composite keys for other flag types and Postgres may
 * evaluate a cast before the `flag_type` filter.
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';

/**
 * Predicate over `user_media_flags` rows (`series_excluded`) that mute one
 * catalog series: its uuid key, or a `tv:<tmdb>` key that resolves to it.
 * The one resolution shared by the notifier's series → users direction and
 * by the preference writer, so they cannot disagree about what a mute names.
 */
export function seriesMuteKeyPredicate(
    sql: postgres.Sql,
    seriesId: string,
): postgres.PendingQuery<postgres.Row[]> {
    return sql`(
        (target_type = 'series' AND LOWER(target_id) = LOWER(${seriesId}::text))
        OR (
            target_type = 'tmdb_tv'
            AND target_id IN (
                SELECT 'tv:' || ei.external_id
                FROM external_ids ei
                WHERE ei.media_id = ${seriesId}::uuid
                  AND ei.provider = 'tmdb'
                  AND ei.media_type = 'tv'
            )
        )
    )`;
}

/** Which of the two flags a user currently holds for one series. */
export async function getSeriesFlagPresence(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
): Promise<{ followed: boolean; muted: boolean }> {
    const [row] = await sql<{ followed: boolean; muted: boolean }[]>`
        SELECT
            EXISTS (
                SELECT 1 FROM user_media_flags
                WHERE user_id = ${userId}::uuid
                  AND flag_type = 'series_episode_notifications'
                  AND LOWER(target_id) = LOWER(${seriesId}::text)
                  AND (expires_at IS NULL OR expires_at > NOW())
            ) AS followed,
            EXISTS (
                SELECT 1 FROM user_media_flags
                WHERE user_id = ${userId}::uuid
                  AND flag_type = 'series_excluded'
                  AND ${seriesMuteKeyPredicate(sql, seriesId)}
            ) AS muted
    `;
    return { followed: row?.followed ?? false, muted: row?.muted ?? false };
}

/** Delete the explicit follow of one series; returns how many rows went. */
export async function deleteSeriesFollow(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
): Promise<number> {
    const rows = await sql`
        DELETE FROM user_media_flags
        WHERE user_id = ${userId}::uuid
          AND flag_type = 'series_episode_notifications'
          AND LOWER(target_id) = LOWER(${seriesId}::text)
        RETURNING 1
    `;
    return rows.length;
}

/** Delete the mute of one series under every key that resolves to it; returns how many rows went. */
export async function deleteSeriesMuteAllKeys(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
): Promise<number> {
    const rows = await sql`
        DELETE FROM user_media_flags
        WHERE user_id = ${userId}::uuid
          AND flag_type = 'series_excluded'
          AND ${seriesMuteKeyPredicate(sql, seriesId)}
        RETURNING 1
    `;
    return rows.length;
}

/**
 * Mark the user's unread new-episode notifications of one series read.
 * `payload` holds the event data as `publishUserEvent` stored it, so the
 * series id is `payload->>'seriesId'` (`mediaId` there is the episode).
 */
export async function markSeriesNewEpisodeNotificationsRead(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
): Promise<number> {
    const rows = await sql<{ id: string }[]>`
        UPDATE user_notifications
        SET read_at = NOW()
        WHERE user_id = ${userId}::uuid
          AND kind = 'library.new_episode'
          AND read_at IS NULL
          AND LOWER(payload->>'seriesId') = LOWER(${seriesId}::text)
        RETURNING id::text AS id
    `;
    return rows.length;
}

/** The user's username, for the username-keyed excluded-series cache entry. */
export async function getUsernameById(sql: postgres.Sql, userId: UserId): Promise<string | null> {
    const [row] = await sql<{ username: string }[]>`
        SELECT username FROM users WHERE id = ${userId}::uuid
    `;
    return row?.username ?? null;
}

export interface SeriesPreferenceListRow {
    series_id: string;
    title: string;
    available: boolean;
    /** created_at as text, microsecond precision, for the keyset cursor. */
    created_at: string;
    flag_id: string;
}

/**
 * One page of a user's series with the given stored choice, newest first
 * (`created_at DESC, id`). Not access-filtered, and a series that no longer
 * exists is still listed (`available = false`, empty title), so the user can
 * clear it. Fetches `limit` rows; the caller asks for one more to learn
 * whether a next page exists.
 */
export async function listSeriesPreferenceRows(
    sql: postgres.Sql,
    userId: UserId,
    opts: {
        flagType: 'series_episode_notifications' | 'series_excluded';
        limit: number;
        after: { createdAt: string; id: string } | null;
    },
): Promise<SeriesPreferenceListRow[]> {
    // Keyset on (created_at DESC, id ASC); a row-value comparison cannot mix directions.
    // The cursor time goes in as text: postgres.js serialises a timestamptz parameter
    // through a JS Date, which drops the microseconds the column holds.
    const after = opts.after
        ? sql`AND (
              f.created_at < (${opts.after.createdAt}::text)::timestamptz
              OR (f.created_at = (${opts.after.createdAt}::text)::timestamptz AND f.id > ${opts.after.id}::uuid)
          )`
        : sql``;
    // eslint-disable-next-line callback-safety/no-unscoped-media-items -- user_id-scoped read of the caller's OWN flags; media_items is only a title lookup. Library/age gating must NOT apply (a user must be able to clear their own choice for a now-denied or deleted title).
    return sql<SeriesPreferenceListRow[]>`
        SELECT LOWER(f.target_id) AS series_id,
               COALESCE(mi.title, '') AS title,
               (mi.id IS NOT NULL AND mi.status = 'active') AS available,
               f.created_at::text AS created_at,
               f.id::text AS flag_id
        FROM user_media_flags f
        LEFT JOIN media_items mi
               ON mi.media_type = 'tv'
              AND mi.id = CASE
                  WHEN f.target_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN f.target_id::uuid
              END
        WHERE f.user_id = ${userId}::uuid
          AND f.flag_type = ${opts.flagType}
          AND f.target_type = 'series'
          AND (f.expires_at IS NULL OR f.expires_at > NOW())
          ${after}
        ORDER BY f.created_at DESC, f.id
        LIMIT ${opts.limit}
    `;
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * "Has this user seen it?" for the assistant's title queries.
 *
 * A series row in `user_media_state` is only `is_watched` once the whole show
 * is done; the episodes carry the real state. A user half-way through a series
 * therefore looked "unwatched" and was offered it as a new discovery. A series
 * counts as seen when any of its episodes is watched or has a resume position.
 *
 * Build a fresh fragment at every use site (postgres.js fragments carry their
 * own parameter slots). The outer query must alias `media_items` as `mi`.
 *
 * @module server/database/queries/assistant-seen.fragment
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';

/** A series with at least one watched or part-watched episode of this user. */
function startedSeries(sql: postgres.Sql, userId: UserId) {
    // eslint-disable-next-line callback-safety/no-unscoped-media-items -- only the caller's own state of a series the outer query already admitted
    return sql`(mi.media_type = 'tv' AND EXISTS (
        SELECT 1 FROM media_items sse
        JOIN media_items sep ON sep.parent_id = sse.id
        JOIN user_media_state sst ON sst.media_id = sep.id AND sst.user_id = ${userId}::uuid
        WHERE sse.parent_id = mi.id AND sse.media_type = 'season'
          AND (sst.is_watched = true OR COALESCE(sst.resume_position_ms, 0) > 0)))`;
}

/** The row's own flag: a movie watched, or a series finished. */
function ownFlag(sql: postgres.Sql, userId: UserId) {
    return sql`COALESCE((SELECT uws.is_watched FROM user_media_state uws WHERE uws.media_id = mi.id AND uws.user_id = ${userId}::uuid), false)`;
}

/**
 * Two select columns: `watched` (seen, or a series the user has started) and
 * `in_progress` (a series started but not finished: "continue", not "new").
 */
export function seenColumns(sql: postgres.Sql, userId: UserId) {
    return sql`(${ownFlag(sql, userId)} OR ${startedSeries(sql, userId)}) AS watched,
            (NOT ${ownFlag(sql, userId)} AND ${startedSeries(sql, userId)}) AS in_progress`;
}

/** WHERE condition: the user has seen (or started) the title. */
export function seenCondition(sql: postgres.Sql, userId: UserId) {
    return sql`(${ownFlag(sql, userId)} OR ${startedSeries(sql, userId)})`;
}

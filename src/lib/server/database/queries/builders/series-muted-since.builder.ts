// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * SQL fragment shared by Continue Watching and Next Up: "the user marked this
 * series Not interested, and has not played anything since".
 *
 * A mute names its series by the catalog uuid (`target_type = 'series'`) or by
 * `tv:<tmdb id>` (`target_type = 'tmdb_tv'`, written from calendar rows that
 * were not in the catalog yet); the TMDB key resolves to the series through
 * `external_ids`, the same resolution `seriesMuteKeyPredicate` gives the
 * preference service and the notifier. A calendar MOVIE mute (`target_type =
 * 'series'` holding a movie id) can never equal a series id, so it never
 * matches.
 *
 * The uuid branch stays an equality on `target_id` so the unique index
 * (user_id, target_id, flag_type) is used. Writers store the lowercase uuid;
 * the uppercase spelling is matched too for legacy rows. Mixed-case spellings
 * are not (a `LOWER(target_id)` would defeat the index). `target_id` is TEXT and
 * is never cast to uuid: it holds composite keys for other flag types.
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';

/**
 * `seriesId` is a uuid-typed SQL expression (e.g. `sql\`season.parent_id\``);
 * `lastPlayedAt` a timestamptz expression that may be NULL (never played).
 * A mute made at or after the last play hides the series; a later play shows it
 * again.
 */
export function buildSeriesMutedSinceFilter(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: postgres.PendingQuery<postgres.Row[]>,
    lastPlayedAt: postgres.PendingQuery<postgres.Row[]>,
): postgres.PendingQuery<postgres.Row[]> {
    return sql`EXISTS (
        SELECT 1 FROM user_media_flags f
        WHERE f.user_id = ${userId}
          AND f.flag_type = 'series_excluded'
          AND (
              (f.target_type = 'series'
                  AND (f.target_id = (${seriesId})::text
                       OR f.target_id = UPPER((${seriesId})::text)))
              OR (
                  f.target_type = 'tmdb_tv'
                  AND f.target_id IN (
                      SELECT 'tv:' || ei.external_id
                      FROM external_ids ei
                      WHERE ei.media_id = ${seriesId}
                        AND ei.provider = 'tmdb'
                        AND ei.media_type = 'tv'
                  )
              )
          )
          AND f.created_at >= COALESCE(${lastPlayedAt}, '-infinity'::timestamptz)
    )`;
}

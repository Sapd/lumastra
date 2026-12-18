// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';
import { Logger } from '../../utils/logger.js';

const logger = Logger.for('Migration16_479_RepairSeriesWatchedFromMigrationBackfill');

/**
 * Repair series-level "watched" rows that the watch-state backfill (M0,
 * a86a744db7, written in April 2026) copied in with `source = 'migration'`.
 *
 * Why: the backfill took Jellyfin's series-level `Played` flag at face value
 * (bulk syncs with `occurred_at` 2026-01-27 and 2026-02-19; on prod the events
 * were recorded 2026-06-11). Jellyfin reports a series as played when NOTHING in
 * it is unplayed for that user, so a series with no episodes always qualifies
 * and a series whose episodes were never played for the user can still carry the
 * flag. Every such `media_type = 'tv'` row got a `migration` `mark_watched`
 * event, so users count as having seen Vikings (0 episodes), Pokemon (1330) and
 * the like. The assistant and recommendations read those rows as "seen".
 *
 * What is repaired: a series-level `user_media_state` row that is watched with
 * `last_event_source = 'migration'` AND the user watched fewer than 50 % of the
 * series' regular episodes. Regular = the season row has `season_number > 0`
 * (NULL counts as 1). The denominator counts regular episodes created before
 * 2026-02-20 (the episodes that existed when the flag was imported; 0 means
 * the series was empty then, and the row is repaired). "Watched" is an episode
 * `user_media_state` row with `is_watched`, from any source. Rows at 50 % or
 * more are kept: the flag is plausible there.
 *
 * Durability: state is derived from the append-only `user_media_events` log, so
 * fixing only the state row would be undone by the next rebuild. The migration
 * therefore sets `repudiated_at` on the live `migration` events of each repaired
 * (user, series) pair, exactly as `repudiateEvents` does, and on the pair's live
 * `state_snapshot` events (a snapshot's payload depended on the repudiated
 * events; `repudiateEvents` cascades the same way). `getEventsSinceLastSnapshot`
 * and the rebuilder ignore repudiated events. Nothing is deleted from the log.
 *
 * State: the repaired pair has no live event left, so the state row is deleted,
 * as the rebuilder does when `computeStateFromEvents` returns null. The one
 * exception is a favourite: `is_favorite` is a plain column, not derived from
 * events, so a favourited row is kept and reset to an empty state instead
 * (unwatched, count 0, no timestamps, no resume point, no event pointer).
 *
 * Pairs that still have a live event of another source (jellyfin-sync, a user
 * mark, a player event, ...) are skipped entirely: no repudiation, no state
 * change. Deriving their state means running the full rebuilder arbitration,
 * which this migration does not copy; they are counted and logged for a manual
 * look. On prod there are none.
 *
 * Local only: the repaired events are `migration` events, which are not in
 * `PUSHABLE_SOURCES` (only lumastra-player / -offline / -user-mark are pushed,
 * see `getUnpushedLumastraItems`), and repudiated events are filtered out of
 * that query anyway. Nothing is appended to the log, so no "unwatched" verdict
 * is queued for Jellyfin or any other provider. `user_media_events` has no
 * triggers; `user_media_state` only has the replica-capture trigger `sync_row`.
 *
 * Idempotent: a repaired pair no longer matches the selection (its row is gone,
 * or reset with `is_watched = false`), so a second run touches nothing.
 * Bounded: row-level work on about 800 pairs in one statement with a 5 s lock
 * timeout, no table locks.
 */
/**
 * One statement, so it is atomic on its own and needs no temp table (the
 * integration-test migration runner applies migrations on a pool, not inside a
 * transaction).
 */
const SQL = `
    WITH series_state AS (
        SELECT st.user_id, st.media_id, st.is_favorite
        FROM user_media_state st
        JOIN media_items series ON series.id = st.media_id AND series.media_type = 'tv'
        WHERE st.is_watched
          AND st.last_event_source = 'migration'
    ),
    regular_episodes AS (
        SELECT season.parent_id AS series_id,
               ep.id AS episode_id,
               ep.created_at < TIMESTAMPTZ '2026-02-20 00:00:00+00' AS in_baseline
        FROM media_items season
        JOIN media_items ep ON ep.parent_id = season.id AND ep.media_type = 'episode'
        WHERE season.media_type = 'season'
          AND COALESCE(season.season_number, 1) > 0
          AND season.parent_id IN (SELECT media_id FROM series_state)
    ),
    candidates AS MATERIALIZED (
        SELECT ss.user_id, ss.media_id, ss.is_favorite,
               EXISTS (
                   SELECT 1 FROM user_media_events e
                    WHERE e.user_id = ss.user_id
                      AND e.media_id = ss.media_id
                      AND e.repudiated_at IS NULL
                      AND e.source <> 'migration'
                      AND e.event_type <> 'state_snapshot'
               ) AS has_other_live_events
        FROM series_state ss
        CROSS JOIN LATERAL (
            SELECT
                count(*) FILTER (WHERE re.in_baseline) AS total,
                count(*) FILTER (WHERE EXISTS (
                    SELECT 1 FROM user_media_state w
                    WHERE w.user_id = ss.user_id
                      AND w.media_id = re.episode_id
                      AND w.is_watched
                )) AS watched
            FROM regular_episodes re
            WHERE re.series_id = ss.media_id
        ) c
        WHERE c.total = 0 OR c.watched * 2 < c.total
    ),
    targets AS MATERIALIZED (
        SELECT user_id, media_id, is_favorite FROM candidates WHERE NOT has_other_live_events
    ),
    repudiated AS (
        UPDATE user_media_events e
           SET repudiated_at = now()
          FROM targets t
         WHERE e.user_id = t.user_id
           AND e.media_id = t.media_id
           AND e.repudiated_at IS NULL
           AND (e.source = 'migration' OR e.event_type = 'state_snapshot')
        RETURNING e.id
    ),
    deleted AS (
        DELETE FROM user_media_state s
         USING targets t
         WHERE s.user_id = t.user_id
           AND s.media_id = t.media_id
           AND s.is_favorite IS NOT TRUE
        RETURNING 1
    ),
    reset AS (
        UPDATE user_media_state s
           SET is_watched = false,
               watch_count = 0,
               resume_position_ms = 0,
               runtime_ms = NULL,
               first_watched_at = NULL,
               last_watched_at = NULL,
               last_event_at = NULL,
               last_event_source = NULL,
               highest_session_elapsed_ms = NULL
          FROM targets t
         WHERE s.user_id = t.user_id
           AND s.media_id = t.media_id
           AND s.is_favorite IS TRUE
        RETURNING 1
    )
    SELECT (SELECT count(*) FROM repudiated)::int AS events_repudiated,
           (SELECT count(*) FROM deleted)::int AS state_rows_deleted,
           (SELECT count(*) FROM reset)::int AS state_rows_reset,
           (SELECT count(*) FROM candidates WHERE has_other_live_events)::int AS pairs_skipped
`;

interface RepairCounts {
    events_repudiated: number;
    state_rows_deleted: number;
    state_rows_reset: number;
    pairs_skipped: number;
}

export const migration_16_479_0: Migration = {
    version: '16.479.0',
    name: 'repair_series_watched_from_migration_backfill',
    description:
        'Repudiate the migration-backfill "watched" verdict on series the user barely watched, and fix the state rows.',
    checksum: generateMigrationChecksum(SQL),
    async up(sql): Promise<void> {
        await sql.unsafe("SET LOCAL lock_timeout = '5s'");
        const [counts] = await sql.unsafe<RepairCounts[]>(SQL);
        logger.info('Repaired series-level watched rows from the migration backfill', {
            eventsRepudiated: counts?.events_repudiated ?? 0,
            stateRowsDeleted: counts?.state_rows_deleted ?? 0,
            stateRowsReset: counts?.state_rows_reset ?? 0,
            pairsSkippedWithOtherLiveEvents: counts?.pairs_skipped ?? 0,
        });
    },
};

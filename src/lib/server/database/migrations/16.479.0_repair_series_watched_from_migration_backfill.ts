// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';
import { Logger } from '../../utils/logger.js';

const logger = Logger.for('Migration16_479_RepairSeriesWatchedFromMigrationBackfill');

/**
 * Repair series-level "watched" rows that the April 2026 watch-state backfill
 * (M0, a86a744db7) copied in with `source = 'migration'`.
 *
 * Why: the backfill took Jellyfin's series-level `Played` flag at face value
 * (bulk syncs of 2026-01-27 and 2026-02-19). Jellyfin reports a series as
 * played when NOTHING in it is unplayed for that user, so a series with no
 * episodes always qualifies and a series whose episodes were never played for
 * the user can still carry the flag. Every such `media_type = 'tv'` row got a
 * `migration` `mark_watched` event, so users count as having seen Vikings (0
 * episodes), Pokemon (1330) and the like. The assistant and recommendations read
 * those rows as "seen".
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
 * State: when no live event remains for the pair the state row is deleted (the
 * rebuilder deletes a row whose events are all gone, `computeStateFromEvents`
 * returning null). When events of other sources remain, `is_watched` is
 * re-arbitrated like the rebuilder does (latest decisive event per source,
 * highest `SOURCE_PRIORITY` wins, source name breaks ties), `watch_count` and the
 * last-event pointer are recomputed from the remaining events, and the other
 * fields are left for the next rebuild.
 *
 * Local only: the repaired events are `migration` events, which are not in
 * `PUSHABLE_SOURCES` (only lumastra-player / -offline / -user-mark are pushed,
 * see `getUnpushedLumastraItems`), and repudiated events are filtered out of
 * that query anyway. Nothing is appended to the log, so no "unwatched" verdict
 * is queued for Jellyfin or any other provider. `user_media_events` has no
 * triggers; `user_media_state` only has the replica-capture trigger `sync_row`.
 *
 * Idempotent: a repaired pair no longer matches the selection (its row is gone
 * or no longer has `last_event_source = 'migration'`), so a second run touches
 * nothing. Bounded: row-level work on about 800 pairs in one transaction with
 * a 5 s lock timeout, no table locks.
 */
/**
 * One statement, so it is atomic on its own and needs no temp table (the
 * integration-test migration runner applies migrations on a pool, not inside a
 * transaction). Data-modifying CTEs all read the statement's starting snapshot,
 * so "live events that remain" is spelled out as a predicate rather than read
 * back after the repudiation.
 */
const SQL = `
    WITH series_state AS (
        SELECT st.user_id, st.media_id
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
    targets AS MATERIALIZED (
        SELECT ss.user_id, ss.media_id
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
    -- What stays live for a repaired pair: everything that is not a migration
    -- event and not a snapshot (all of which are repudiated above).
    live AS (
        SELECT e.user_id, e.media_id, e.source, e.event_type, e.occurred_at, e.recorded_at
        FROM user_media_events e
        JOIN targets t ON t.user_id = e.user_id AND t.media_id = e.media_id
        WHERE e.repudiated_at IS NULL
          AND e.source <> 'migration'
          AND e.event_type <> 'state_snapshot'
    ),
    deleted AS (
        DELETE FROM user_media_state s
         USING targets t
         WHERE s.user_id = t.user_id
           AND s.media_id = t.media_id
           AND NOT EXISTS (
               SELECT 1 FROM live l WHERE l.user_id = t.user_id AND l.media_id = t.media_id
           )
        RETURNING 1
    ),
    -- Pairs that keep live events of other sources: re-arbitrate the verdict
    -- the way computeStateFromEvents does.
    latest_decisive AS (
        SELECT DISTINCT ON (user_id, media_id, source)
               user_id, media_id, source, event_type
        FROM live
        WHERE event_type IN ('completed', 'mark_watched', 'mark_unwatched')
        ORDER BY user_id, media_id, source, occurred_at DESC, recorded_at DESC
    ),
    verdict AS (
        SELECT DISTINCT ON (user_id, media_id)
               user_id, media_id, (event_type <> 'mark_unwatched') AS is_watched
        FROM latest_decisive
        ORDER BY user_id, media_id,
                 CASE source
                     WHEN 'lumastra-user-mark' THEN 100
                     WHEN 'lumastra-player' THEN 90
                     WHEN 'lumastra-offline' THEN 90
                     ELSE 10
                 END DESC,
                 source ASC
    ),
    newest AS (
        SELECT DISTINCT ON (user_id, media_id)
               user_id, media_id, occurred_at, source
        FROM live
        ORDER BY user_id, media_id, occurred_at DESC, recorded_at DESC
    ),
    tally AS (
        SELECT user_id, media_id,
               count(*) FILTER (WHERE event_type IN ('completed', 'mark_watched')) AS positives,
               count(*) FILTER (WHERE event_type = 'mark_unwatched') AS negatives
        FROM live
        GROUP BY user_id, media_id
    ),
    recomputed AS (
        UPDATE user_media_state s
           SET is_watched = COALESCE(v.is_watched, false),
               watch_count = CASE
                   WHEN COALESCE(v.is_watched, false)
                       THEN GREATEST(1, tl.positives - tl.negatives)
                   ELSE GREATEST(0, tl.positives - tl.negatives)
               END,
               last_event_at = n.occurred_at,
               last_event_source = n.source
          FROM newest n
          JOIN tally tl ON tl.user_id = n.user_id AND tl.media_id = n.media_id
          LEFT JOIN verdict v ON v.user_id = n.user_id AND v.media_id = n.media_id
         WHERE s.user_id = n.user_id
           AND s.media_id = n.media_id
        RETURNING 1
    )
    SELECT (SELECT count(*) FROM repudiated)::int AS events_repudiated,
           (SELECT count(*) FROM deleted)::int AS state_rows_deleted,
           (SELECT count(*) FROM recomputed)::int AS state_rows_recomputed
`;

interface RepairCounts {
    events_repudiated: number;
    state_rows_deleted: number;
    state_rows_recomputed: number;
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
            stateRowsRecomputed: counts?.state_rows_recomputed ?? 0,
        });
    },
};

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';

/**
 * Reopen `tmdb-metadata-sync` for owned movies whose TMDB row is only the
 * discovery sweep's partial merge (no `poster_path` key). The sweep marked the
 * stage completed on such rows, so the per-item sync that stores the full
 * detail, and with it the TMDB poster candidates, never ran. Those movies had
 * no poster once a local `folder.jpg` went away (prod: 568 rows, all fetched
 * 2026-01). `pending` is a sweepable status; the stage sweep re-runs them.
 */
const SQL = `
    UPDATE media_item_stage_state s
       SET status = 'pending',
           skipped_reason = NULL,
           next_eligible_at = NULL,
           declines = 0,
           declines_since = NULL,
           updated_at = now()
      FROM media_items mi
     WHERE s.media_item_id = mi.id
       AND s.stage_id = 'tmdb-metadata-sync'
       AND s.status = 'completed'
       AND mi.media_type = 'movie'
       AND mi.has_files
       AND EXISTS (
           SELECT 1 FROM provider_metadata pm
            WHERE pm.media_id = mi.id AND pm.provider = 'tmdb'
              AND NOT pm.metadata ? 'poster_path'
       );
`;

export const migration_16_474_0: Migration = {
    version: '16.474.0',
    name: 'reopen_tmdb_sync_partial_rows',
    description: 'Re-run the TMDB sync for owned movies that only have a partial TMDB row.',
    checksum: generateMigrationChecksum(SQL),
    async up(sql): Promise<void> {
        await sql.unsafe(`SET LOCAL lock_timeout = '5s';\n${SQL}`);
    },
};

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';

/**
 * Second pass of the shifted-episode-title repair (16.481.0).
 *
 * 16.481.0 reopened series-sync, but a routine sync only fetches the seasons
 * that look changed (series-season-refresh-plan.ts), so its reconciliation saw
 * a partial catalog and left older seasons shifted (prod 2026-12-21: South
 * Park S1, Conan O'Brien Must Go S1, Fireman Sam S5-S13, NOVA S48). Removing
 * `seasons_full_fetch_at` from the series' TMDB row makes the next routine sync
 * a full fetch, so reconciliation sees every season.
 *
 * The signature now also ignores a trailing part marker: TMDB titles the
 * halves of a two-parter "Homefront (1)" where the file says "Homefront"
 * (DS9 S4 stayed shifted from E11 on; the matcher learned the same rule).
 * Prod 2026-12-21: 40 series.
 */
const SQL = `
    WITH eps AS (
      SELECT series.id sid, ep.id eid, ep.title_binding tb, ep.metadata_locked ml,
         lower(regexp_replace(regexp_replace(ep.title, '\\s*\\([0-9]+\\)$', ''), '[^[:alnum:]]', '', 'g')) nt,
         lower(regexp_replace(regexp_replace(regexp_replace(
            substring(regexp_replace(mf.file_path, '^.*/', '') from '[Ss][0-9]+[Ee][0-9]+(?:-?[Ee]?[0-9]+)* - (.+)\\.[[:alnum:]]+$'),
            ' - [^ ]*([0-9]{3,4}[pi]|DVD|SDTV|HDTV)[^ ]*( (Proper|Remux|REPACK))?$', '', 'i'),
            '\\s*\\([0-9]+\\)$', ''),
            '[^[:alnum:]]', '', 'g')) nf
      FROM media_items series
      JOIN media_items season ON season.parent_id = series.id AND season.media_type = 'season'
      JOIN media_items ep ON ep.parent_id = season.id AND ep.media_type = 'episode'
      JOIN media_file_items mfi ON mfi.media_item_id = ep.id AND mfi.is_default
      JOIN media_files mf ON mf.id = mfi.file_id
      WHERE series.media_type = 'tv' AND series.has_files
    ), shifted AS (
    SELECT DISTINCT a.sid FROM eps a
    WHERE a.nf <> '' AND a.nf <> a.nt AND NOT a.ml AND a.tb IS DISTINCT FROM 'identity'
      AND EXISTS (SELECT 1 FROM media_items b
                  JOIN media_items bs ON bs.id = b.parent_id AND bs.media_type = 'season'
                  WHERE bs.parent_id = a.sid AND b.media_type = 'episode' AND b.id <> a.eid
                    AND lower(regexp_replace(regexp_replace(b.title, '\\s*\\([0-9]+\\)$', ''), '[^[:alnum:]]', '', 'g')) = a.nf)
    ), full_fetch AS (
    UPDATE provider_metadata pm
       SET metadata = pm.metadata - 'seasons_full_fetch_at', updated_at = now()
      FROM shifted
     WHERE pm.media_id = shifted.sid AND pm.provider = 'tmdb'
       AND jsonb_typeof(pm.metadata) = 'object'
    )
    UPDATE media_item_stage_state s
       SET status = 'pending',
           skipped_reason = NULL,
           next_eligible_at = NULL,
           invalidated_at = now(),
           declines = 0,
           declines_since = NULL,
           updated_at = now()
      FROM shifted
     WHERE s.media_item_id = shifted.sid
       AND s.stage_id = 'series-sync'
       AND s.status IN ('completed', 'failed_permanent', 'skipped_permanent');
`;

export const migration_16_482_0: Migration = {
    version: '16.482.0',
    name: 'full_resync_for_shifted_episode_titles',
    description:
        'Re-run a full-season series sync for series whose episode titles are still shifted against their file names.',
    checksum: generateMigrationChecksum(SQL),
    async up(sql): Promise<void> {
        await sql.unsafe(`SET LOCAL lock_timeout = '5s';\n${SQL}`);
    },
};

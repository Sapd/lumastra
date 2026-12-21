// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';

/**
 * Third pass of the shifted-episode-title repair (16.481.0, 16.482.0), same
 * full-season re-sync for the same signature.
 *
 * After 16.482.0, The Office S6 stayed shifted from E16 on: the file
 * "Manager and Salesman" is TMDB's "The Manager and the Salesman", and the
 * double file "S06E17-18 - The Delivery" did not yet hold TMDB's single
 * "The Delivery" on its first row. The matcher now ignores articles in an
 * exact title match and proposes the first row of such a range file for the
 * episode it names, so a full-season reconciliation can rebind the season.
 * The signature does not strip articles, so it reaches The Office only
 * because other rows of the series carry it; a series shifted ONLY by a dropped
 * article is not reopened here and waits for its routine monthly full fetch.
 * Prod 2026-12-21: 37 series carry the signature; most of them re-sync
 * without a change.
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

export const migration_16_483_0: Migration = {
    version: '16.483.0',
    name: 'full_resync_for_shifted_episode_titles_again',
    description:
        'Re-run a full-season series sync once more for series whose episode titles are still shifted against their file names.',
    checksum: generateMigrationChecksum(SQL),
    async up(sql): Promise<void> {
        await sql.unsafe(`SET LOCAL lock_timeout = '5s';\n${SQL}`);
    },
};

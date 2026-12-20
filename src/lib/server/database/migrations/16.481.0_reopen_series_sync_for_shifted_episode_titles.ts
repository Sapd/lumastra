// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';

/**
 * Re-run `series-sync` for series whose episode titles are shifted against
 * their files, so its automatic episode reconciliation rebinds them with the
 * fixed filename-title matcher (episode-reconciliation.service.ts).
 *
 * The shift: Sonarr/TVDB number a double pilot `S01E01-02`, TMDB counts it as
 * one episode, so positional binding gave every later file the previous
 * catalog episode's title and description (prod: Star Trek TNG/DS9/Voyager,
 * Knight Rider, Monk, The Office, ...). Airing-order swaps look the same.
 * Reconciliation never fixed them because it read Sonarr's ` - Bluray-720p`
 * suffix as a second title and a range file's second half blocked the chain.
 *
 * Signature, per series: an unlocked, not identity-bound episode whose file
 * names a title (quality suffix stripped, punctuation ignored) that is not its
 * own title but IS another episode's title in the same series. Prod dry run
 * 2026-12-20: 50 series reopened, a superset of the 25 the matcher changes.
 * The sync only rebinds on exact filename-title evidence; for the rest it is
 * an ordinary re-sync. `invalidated_at` keeps the series-sync freshness guard
 * from skipping the run.
 */
const SQL = `
    WITH eps AS (
      SELECT series.id sid, ep.id eid, ep.title_binding tb, ep.metadata_locked ml,
         lower(regexp_replace(ep.title, '[^[:alnum:]]', '', 'g')) nt,
         lower(regexp_replace(regexp_replace(
            substring(regexp_replace(mf.file_path, '^.*/', '') from '[Ss][0-9]+[Ee][0-9]+(?:-?[Ee]?[0-9]+)* - (.+)\\.[[:alnum:]]+$'),
            ' - [^ ]*([0-9]{3,4}[pi]|DVD|SDTV|HDTV)[^ ]*( (Proper|Remux|REPACK))?$', '', 'i'),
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
                    AND lower(regexp_replace(b.title, '[^[:alnum:]]', '', 'g')) = a.nf)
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

export const migration_16_481_0: Migration = {
    version: '16.481.0',
    name: 'reopen_series_sync_for_shifted_episode_titles',
    description:
        'Re-run the series sync for series whose episode titles are shifted against their file names.',
    checksum: generateMigrationChecksum(SQL),
    async up(sql): Promise<void> {
        await sql.unsafe(`SET LOCAL lock_timeout = '5s';\n${SQL}`);
    },
};

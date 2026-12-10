// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';
import { Logger } from '../../utils/logger.js';

const logger = Logger.for('Migration16_476_SeriesFollowMuteExclusive');

/**
 * Drop a "Not interested" series mute where the same user also explicitly
 * follows that series. The mute and the follow are both `user_media_flags`
 * rows, and nothing stopped both from existing. An explicit follow outranks a
 * mute (`isNewEpisodeDeliverySuppressed`, `effectiveFollow`), so the leftover
 * mute has no effect and only misleads the settings screen.
 *
 * A mute matches a follow when:
 *   - target_type 'series': the mute's media id equals the follow's media id;
 *   - target_type 'tmdb_tv' (`tv:<tmdb id>`): the TMDB TV id resolves through
 *     `external_ids` to a catalog TV series the user follows.
 *
 * A follow only counts while it is effective (not expired), as in
 * `isNewEpisodeDeliverySuppressed`. Mutes of other users, mutes without a
 * follow and expired follows are left alone. Ids are compared as text, never
 * cast, so composite-key rows of other flag types cannot raise 22P02.
 */
const SQL = `
    DELETE FROM user_media_flags m
    WHERE m.flag_type = 'series_excluded'
      AND (
          (m.target_type = 'series' AND EXISTS (
              SELECT 1 FROM user_media_flags f
              WHERE f.user_id = m.user_id
                AND f.flag_type = 'series_episode_notifications'
                AND LOWER(f.target_id) = LOWER(m.target_id)
                AND (f.expires_at IS NULL OR f.expires_at > now())
          ))
          OR
          (m.target_type = 'tmdb_tv' AND m.target_id LIKE 'tv:%' AND EXISTS (
              SELECT 1
              FROM external_ids ei
              JOIN media_items mi ON mi.id = ei.media_id AND mi.media_type = 'tv'
              JOIN user_media_flags f
                ON f.user_id = m.user_id
               AND f.flag_type = 'series_episode_notifications'
               AND LOWER(f.target_id) = mi.id::text
               AND (f.expires_at IS NULL OR f.expires_at > now())
              WHERE ei.provider = 'tmdb'
                AND ei.media_type = 'tv'
                AND ei.external_id = split_part(m.target_id, ':', 2)
          ))
      )
    RETURNING m.user_id, m.target_id, m.target_type
`;

interface RemovedMute {
    user_id: string;
    target_id: string;
    target_type: string;
}

export const migration_16_476_0: Migration = {
    version: '16.476.0',
    name: 'series_follow_mute_exclusive',
    description: 'Drop series mutes that collide with an explicit series follow.',
    checksum: generateMigrationChecksum(SQL),
    async up(sql): Promise<void> {
        await sql.unsafe("SET LOCAL lock_timeout = '5s'");
        const removed = await sql.unsafe<RemovedMute[]>(SQL);
        logger.info('Dropped series mutes that collide with an explicit follow', {
            count: removed.length,
            rows: removed.map((r) => ({
                user_id: r.user_id,
                target_id: r.target_id,
                target_type: r.target_type,
            })),
        });
    },
};

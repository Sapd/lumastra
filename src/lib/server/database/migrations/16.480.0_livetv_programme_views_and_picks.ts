// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';

/**
 * Live TV picks: "on now / soon, for you" on the home page.
 *
 * - livetv_programme_views: the programmes a viewer had on, snapshotted at
 *   watch time (the guide is replaced on every EPG import and keeps about a
 *   day of the past). watched_seconds sums the heartbeats (capped per beat),
 *   so leaving and coming back an hour later does not count the hour.
 * - user_livetv_picks: the hourly task's matches of those interests against
 *   the coming guide; the home page only reads these rows.
 * - user_livetv_pick_dismissals: "not interested" for one airing.
 *
 * channel_id / channel_ids carry no FK: a view outlives a removed channel, and
 * a pick re-checks its channels against the lineup when it is read.
 */
const SQL = `
    CREATE TABLE livetv_programme_views (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title_key text NOT NULL,
        programme_start timestamptz NOT NULL,
        programme_end timestamptz NOT NULL,
        channel_id uuid,
        title text NOT NULL,
        description text,
        genres text[],
        first_seen_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz NOT NULL DEFAULT now(),
        watched_seconds integer NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, title_key, programme_start),
        CHECK (programme_end > programme_start)
    );
    CREATE INDEX idx_livetv_programme_views_last_seen ON livetv_programme_views (last_seen_at);

    CREATE TABLE user_livetv_picks (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title_key text NOT NULL,
        start_time timestamptz NOT NULL,
        end_time timestamptz NOT NULL,
        title text NOT NULL,
        description text,
        channel_ids uuid[] NOT NULL,
        reason text NOT NULL CHECK (reason IN ('club', 'competition', 'show', 'slot')),
        reason_label text,
        competition text,
        home text,
        away text,
        score integer NOT NULL,
        computed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, title_key, start_time)
    );
    CREATE INDEX idx_user_livetv_picks_user_end ON user_livetv_picks (user_id, end_time);

    CREATE TABLE user_livetv_pick_dismissals (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title_key text NOT NULL,
        start_time timestamptz NOT NULL,
        dismissed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, title_key, start_time)
    );
`;

export const migration_16_480_0: Migration = {
    version: '16.480.0',
    name: 'livetv_programme_views_and_picks',
    description:
        'Remember the Live TV programmes each user watched and precompute home-page picks.',
    checksum: generateMigrationChecksum(SQL),
    async up(sql): Promise<void> {
        await sql.unsafe(`SET LOCAL lock_timeout = '5s';\n${SQL}`);
    },
};

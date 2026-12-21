// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { BASE_SCHEMA_VERSION } from './base-schema.js';
import { MIGRATIONS } from './migrate-schema.js';

function compareVersions(a: string, b: string): number {
    const left = a.split('.').map(Number);
    const right = b.split('.').map(Number);
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const diff = (left[i] ?? 0) - (right[i] ?? 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

// Versions, names and checksums of a migration that has been deployed stay immutable, so
// every migration registered here is one that no deployed database has applied yet.
describe('production migration registry', () => {
    it('registers every version and migration name exactly once', () => {
        expect(new Set(MIGRATIONS.map((migration) => migration.version)).size).toBe(
            MIGRATIONS.length,
        );
        expect(new Set(MIGRATIONS.map((migration) => migration.name)).size).toBe(MIGRATIONS.length);
    });

    it('registers only migrations newer than the squashed base schema', () => {
        for (const migration of MIGRATIONS) {
            expect(
                compareVersions(migration.version, BASE_SCHEMA_VERSION),
                `${migration.version} is at or below BASE_SCHEMA_VERSION ${BASE_SCHEMA_VERSION}: its file was squashed away or it will never run`,
            ).toBeGreaterThan(0);
        }
    });

    it('lists the migrations newer than the squashed base, in order', () => {
        expect(MIGRATIONS.map((m) => ({ version: m.version, name: m.name }))).toEqual([
            { version: '16.468.0', name: 'play_sessions_download_purpose' },
            { version: '16.469.0', name: 'trickplay_measured_height' },
            { version: '16.470.0', name: 'downloads_permission_and_log' },
            { version: '16.471.0', name: 'download_events_archive_kind' },
            { version: '16.472.0', name: 'livetv_source_deleting_since' },
            { version: '16.473.0', name: 'livetv_source_category_exclusions' },
            { version: '16.474.0', name: 'reopen_tmdb_sync_partial_rows' },
            { version: '16.475.0', name: 'year_in_review_dismissals' },
            { version: '16.476.0', name: 'series_follow_mute_exclusive' },
            { version: '16.477.0', name: 'arr_language_wishes' },
            { version: '16.478.0', name: 'user_assistant_dossier' },
            { version: '16.479.0', name: 'repair_series_watched_from_migration_backfill' },
            { version: '16.480.0', name: 'livetv_programme_views_and_picks' },
            { version: '16.481.0', name: 'reopen_series_sync_for_shifted_episode_titles' },
            { version: '16.482.0', name: 'full_resync_for_shifted_episode_titles' },
            { version: '16.483.0', name: 'full_resync_for_shifted_episode_titles_again' },
        ]);
    });
});

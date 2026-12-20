// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import { MIGRATIONS } from '../migrate-schema.js';
import { getTestDb } from '../../../../../tests/integration/setup/test-database.js';

/**
 * Seed a series with one season. Each episode is `[title, fileName | null]`;
 * a file name links a file to the episode.
 */
async function seedSeries(
    db: postgres.Sql,
    episodes: [string, string | null, { locked?: boolean; binding?: string }?][],
    stage = 'completed',
): Promise<string> {
    const [{ id: seriesId }] = await db<{ id: string }[]>`
        INSERT INTO media_items (title, media_type, status, has_files)
        VALUES ('Amber Lantern Couriers', 'tv', 'active', true) RETURNING id`;
    const [{ id: seasonId }] = await db<{ id: string }[]>`
        INSERT INTO media_items (title, media_type, parent_id, season_number, status)
        VALUES ('Season 1', 'season', ${seriesId}, 1, 'active') RETURNING id`;
    for (const [index, [title, fileName, opts]] of episodes.entries()) {
        const [{ id: episodeId }] = await db<{ id: string }[]>`
            INSERT INTO media_items (title, media_type, parent_id, season_number, episode_number, status, title_binding, metadata_locked)
            VALUES (${title}, 'episode', ${seasonId}, 1, ${index + 1}, 'active', ${opts?.binding ?? 'position'}, ${opts?.locked ?? false})
            RETURNING id`;
        if (!fileName) continue;
        const [{ id: fileId }] = await db<{ id: string }[]>`
            INSERT INTO media_files (file_path) VALUES (${`/test/${seriesId}/${fileName}`})
            ON CONFLICT (file_path) DO UPDATE SET file_path = EXCLUDED.file_path RETURNING id`;
        await db`INSERT INTO media_file_items (media_item_id, file_id, is_default) VALUES (${episodeId}, ${fileId}, true)`;
    }
    await db`INSERT INTO media_item_stage_state (media_item_id, stage_id, processing_version, status, completed_at)
             VALUES (${seriesId}, 'series-sync', 1, ${stage}, now() - interval '1 day')`;
    return seriesId;
}

async function stage(db: postgres.Sql, id: string) {
    const [row] = await db<{ status: string; invalidated: boolean }[]>`
        SELECT status, invalidated_at IS NOT NULL AS invalidated FROM media_item_stage_state
        WHERE media_item_id = ${id} AND stage_id = 'series-sync'`;
    return row;
}

describe('16.481.0 reopen series-sync for shifted episode titles', () => {
    const migration = MIGRATIONS.find((m) => m.version === '16.481.0');

    it('is registered', () => {
        expect(migration?.name).toBe('reopen_series_sync_for_shifted_episode_titles');
    });

    it('reopens only series whose files name another episode of the series', async () => {
        const db = getTestDb();
        const ids: string[] = [];
        try {
            // Double pilot shift: the E03 file is titled like episode 2.
            const shifted = await seedSeries(db, [
                [
                    'The Lighthouse Opens',
                    'Amber - S01E01-02 - The Lighthouse Opens - Bluray-720p.mkv',
                ],
                ['Salt in the Gears', 'Amber - S01E01-02 - The Lighthouse Opens - Bluray-720p.mkv'],
                ['The Ferry Bell', 'Amber - S01E03 - Salt in the Gears - Bluray-720p.mkv'],
            ]);
            // Colon written as " - ", quality "WEBDL-1080p Proper": still the same title.
            const correct = await seedSeries(db, [
                [
                    'Harbour: Oblivion',
                    'Amber - S01E01 - Harbour - Oblivion - WEBDL-1080p Proper.mkv',
                ],
                ['Night Tide', 'Amber - S01E02 - Night Tide - DVD.mkv'],
            ]);
            // A swap whose rows are all identity-bound or locked was already decided.
            const settled = await seedSeries(db, [
                [
                    'Night Tide',
                    'Amber - S01E01 - Salt in the Gears - SDTV.mkv',
                    { binding: 'identity' },
                ],
                ['Salt in the Gears', 'Amber - S01E02 - Night Tide - SDTV.mkv', { locked: true }],
            ]);
            // Filename title matches no episode of the series (other language).
            const foreign = await seedSeries(db, [
                ['Die Fähre läutet', 'Amber - S01E01 - The Ferry Bell - Bluray-720p.mkv'],
            ]);
            // The other episode's title is enough even without a file of its own.
            const ghost = await seedSeries(
                db,
                [
                    ['Night Tide', 'Amber - S01E01 - Salt in the Gears - HDTV-720p.mkv'],
                    ['Salt in the Gears', null],
                ],
                'failed_permanent',
            );
            ids.push(shifted, correct, settled, foreign, ghost);

            await db.begin(async (tx) => {
                await migration!.up(tx);
            });

            expect(await stage(db, shifted)).toEqual({ status: 'pending', invalidated: true });
            expect(await stage(db, ghost)).toEqual({ status: 'pending', invalidated: true });
            expect(await stage(db, correct)).toEqual({ status: 'completed', invalidated: false });
            expect(await stage(db, settled)).toEqual({ status: 'completed', invalidated: false });
            expect(await stage(db, foreign)).toEqual({ status: 'completed', invalidated: false });
        } finally {
            await db`DELETE FROM media_items WHERE media_type = 'episode' AND parent_id IN (SELECT id FROM media_items WHERE parent_id = ANY(${ids}::uuid[]))`;
            await db`DELETE FROM media_items WHERE parent_id = ANY(${ids}::uuid[])`;
            await db`DELETE FROM media_items WHERE id = ANY(${ids}::uuid[])`;
        }
    });
});

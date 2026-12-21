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

describe('16.483.0 full re-sync for still-shifted episode titles, again', () => {
    const migration = MIGRATIONS.find((m) => m.version === '16.483.0');

    async function fullFetchKey(db: postgres.Sql, id: string): Promise<boolean> {
        const [row] = await db<{ has: boolean }[]>`
            SELECT metadata ? 'seasons_full_fetch_at' AS has FROM provider_metadata
            WHERE media_id = ${id} AND provider = 'tmdb'`;
        return row.has;
    }

    it('repeats 16.482.0 exactly', () => {
        const first = MIGRATIONS.find((m) => m.version === '16.482.0');
        expect(migration?.checksum).toBe(first?.checksum);
    });

    it('is registered', () => {
        expect(migration?.name).toBe('full_resync_for_shifted_episode_titles_again');
    });

    it('forces a full-season sync where a file names another episode, part markers ignored', async () => {
        const db = getTestDb();
        const ids: string[] = [];
        try {
            // TMDB "Salt in the Gears (2)" on E3; the E4 file says "Salt in the Gears".
            const parts = await seedSeries(db, [
                ['The Lighthouse Opens (1)', 'Amber - S01E01 - The Our Man - DVD.mkv'],
                ['The Ferry Bell', 'Amber - S01E02 - The Ferry Bell - DVD.mkv'],
                ['Salt in the Gears (2)', 'Amber - S01E03 - Night Tide - DVD.mkv'],
                ['Last Light', 'Amber - S01E04 - Salt in the Gears - DVD.mkv'],
            ]);
            const correct = await seedSeries(db, [
                ['Night Tide (1)', 'Amber - S01E01 - Night Tide (1) - DVD.mkv'],
                ['Night Tide (2)', 'Amber - S01E02 - Night Tide (2) - DVD.mkv'],
            ]);
            // Same signature, but every shifted row was settled on purpose, or a sync runs.
            const shiftedRows = (opts: { locked?: boolean; binding?: string }) =>
                [
                    ['Salt in the Gears (2)', 'Amber - S01E03 - Night Tide - DVD.mkv', opts],
                    ['Last Light', 'Amber - S01E04 - Salt in the Gears - DVD.mkv', opts],
                ] as [string, string, { locked?: boolean; binding?: string }][];
            const locked = await seedSeries(db, shiftedRows({ locked: true }));
            const identity = await seedSeries(db, shiftedRows({ binding: 'identity' }));
            const running = await seedSeries(db, shiftedRows({}), 'running');
            const gaveUp = await seedSeries(db, shiftedRows({}), 'failed_permanent');
            ids.push(parts, correct, locked, identity, running, gaveUp);
            for (const id of ids)
                await db`INSERT INTO provider_metadata (media_id, provider, metadata)
                    VALUES (${id}, 'tmdb', ${db.json({ name: 'x', seasons_full_fetch_at: '2026-12-20T23:12:00.000Z' })})`;

            await db.begin(async (tx) => {
                await migration!.up(tx);
            });

            expect(await stage(db, parts)).toEqual({ status: 'pending', invalidated: true });
            expect(await fullFetchKey(db, parts)).toBe(false);
            expect(await stage(db, correct)).toEqual({ status: 'completed', invalidated: false });
            expect(await fullFetchKey(db, correct)).toBe(true);
            for (const settled of [locked, identity]) {
                expect(await stage(db, settled)).toEqual({
                    status: 'completed',
                    invalidated: false,
                });
                expect(await fullFetchKey(db, settled)).toBe(true);
            }
            expect(await stage(db, running)).toEqual({ status: 'running', invalidated: false });
            expect(await stage(db, gaveUp)).toEqual({ status: 'pending', invalidated: true });
        } finally {
            await db`DELETE FROM media_items WHERE media_type = 'episode' AND parent_id IN (SELECT id FROM media_items WHERE parent_id = ANY(${ids}::uuid[]))`;
            await db`DELETE FROM media_items WHERE parent_id = ANY(${ids}::uuid[])`;
            await db`DELETE FROM media_items WHERE id = ANY(${ids}::uuid[])`;
        }
    });
});

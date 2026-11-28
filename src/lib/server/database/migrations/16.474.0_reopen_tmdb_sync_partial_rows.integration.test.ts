// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import { MIGRATIONS } from '../migrate-schema.js';
import { hasFullTmdbDetail } from '../queries/ai-sync.queries.js';
import { getTestDb } from '../../../../../tests/integration/setup/test-database.js';

async function seedMovie(
    db: postgres.Sql,
    opts: { hasFiles: boolean; tmdbMeta: Record<string, unknown>; stageStatus: string },
): Promise<string> {
    const id = crypto.randomUUID();
    await db`INSERT INTO media_items (id, title, media_type, status, has_files)
             VALUES (${id}::uuid, 'Partial Row Movie', 'movie', 'active', ${opts.hasFiles})`;
    await db`INSERT INTO provider_metadata (media_id, provider, metadata)
             VALUES (${id}::uuid, 'tmdb', ${db.json(opts.tmdbMeta as postgres.JSONValue)})`;
    await db`INSERT INTO media_item_stage_state (media_item_id, stage_id, processing_version, status, completed_at)
             VALUES (${id}::uuid, 'tmdb-metadata-sync', 1, ${opts.stageStatus}, now())`;
    return id;
}

async function stageStatus(db: postgres.Sql, id: string): Promise<string | undefined> {
    const [row] = await db<{ status: string }[]>`
        SELECT status FROM media_item_stage_state
        WHERE media_item_id = ${id}::uuid AND stage_id = 'tmdb-metadata-sync'`;
    return row?.status;
}

describe('16.474.0 reopen tmdb-metadata-sync for partial TMDB rows', () => {
    const migration = MIGRATIONS.find((m) => m.version === '16.474.0');
    const sweepShape = { cast: [], popularity: 12.5, discovery_detail_synced_at: '2026-01-25' };

    it('is registered', () => {
        expect(migration?.name).toBe('reopen_tmdb_sync_partial_rows');
    });

    it('hasFullTmdbDetail: key presence decides, a null poster counts as full', async () => {
        const db = getTestDb();
        const ids: string[] = [];
        try {
            const partial = await seedMovie(db, {
                hasFiles: true,
                tmdbMeta: sweepShape,
                stageStatus: 'completed',
            });
            const full = await seedMovie(db, {
                hasFiles: true,
                tmdbMeta: { id: 1, title: 'X', poster_path: '/p.jpg' },
                stageStatus: 'completed',
            });
            const noPoster = await seedMovie(db, {
                hasFiles: true,
                tmdbMeta: { id: 2, title: 'Y', poster_path: null },
                stageStatus: 'completed',
            });
            ids.push(partial, full, noPoster);
            expect(await hasFullTmdbDetail(db, partial)).toBe(false);
            expect(await hasFullTmdbDetail(db, full)).toBe(true);
            expect(await hasFullTmdbDetail(db, noPoster)).toBe(true);
            expect(await hasFullTmdbDetail(db, crypto.randomUUID())).toBe(false);
        } finally {
            await db`DELETE FROM media_items WHERE id = ANY(${ids}::uuid[])`;
        }
    });

    it('reopens only completed owned movies with a partial row', async () => {
        const db = getTestDb();
        const ids: string[] = [];
        try {
            const target = await seedMovie(db, {
                hasFiles: true,
                tmdbMeta: sweepShape,
                stageStatus: 'completed',
            });
            const full = await seedMovie(db, {
                hasFiles: true,
                tmdbMeta: { id: 1, poster_path: null },
                stageStatus: 'completed',
            });
            const notOwned = await seedMovie(db, {
                hasFiles: false,
                tmdbMeta: sweepShape,
                stageStatus: 'completed',
            });
            const failed = await seedMovie(db, {
                hasFiles: true,
                tmdbMeta: sweepShape,
                stageStatus: 'failed_permanent',
            });
            ids.push(target, full, notOwned, failed);

            await db.begin(async (tx) => {
                await migration!.up(tx);
            });

            expect(await stageStatus(db, target)).toBe('pending');
            expect(await stageStatus(db, full)).toBe('completed');
            expect(await stageStatus(db, notOwned)).toBe('completed');
            expect(await stageStatus(db, failed)).toBe('failed_permanent');
        } finally {
            await db`DELETE FROM media_items WHERE id = ANY(${ids}::uuid[])`;
        }
    });
});

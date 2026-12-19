// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * An operator's id (`source = 'manual'`) is never deleted or replaced by an
 * automated writer, however old it is. The convergence window only protects
 * fresh rows, so the old manual id used to be swapped out by the next scan.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../tests/integration/helpers/cleanup.js';
import {
    createTestMediaItem,
    insertTestMediaItem,
} from '../../../../tests/integration/fixtures/index.js';
import { CatalogService } from './catalog.service.js';

describe('CatalogService manual id protection (integration)', () => {
    let sql: postgres.Sql;
    let service: CatalogService;

    beforeAll(() => {
        sql = getTestDb();
        service = new CatalogService(sql, { skipLifecycleHooks: true });
    });
    afterAll(async () => {
        await closeTestDb();
    });
    beforeEach(async () => {
        await truncateTables(sql, TEST_TABLES.media);
    });

    const tmdbRows = (mediaId: string) =>
        sql<{ external_id: string; source: string | null }[]>`
            SELECT external_id, source FROM external_ids
            WHERE media_id = ${mediaId}::uuid AND provider = 'tmdb'`;

    async function itemWithOldManualId(): Promise<string> {
        const item = createTestMediaItem({ media_type: 'movie' });
        await insertTestMediaItem(sql, item);
        await service.upsertExternalId(item.id, {
            provider: 'tmdb',
            id: '100',
            mediaType: 'movie',
            source: 'manual',
        });
        await sql`UPDATE external_ids SET created_at = now() - interval '90 days' WHERE media_id = ${item.id}::uuid`;
        return item.id;
    }

    it('keeps an old manual id when an automated writer offers another', async () => {
        const id = await itemWithOldManualId();

        const result = await service.upsertExternalIdDetailed(id, {
            provider: 'tmdb',
            id: '200',
            mediaType: 'movie',
            source: 'scanner',
        });

        expect(result).toEqual({ written: false, changed: false });
        expect(await tmdbRows(id)).toEqual([{ external_id: '100', source: 'manual' }]);
    });

    it('keeps the manual source when an automated writer re-confirms the same id', async () => {
        const id = await itemWithOldManualId();

        await service.upsertExternalId(id, {
            provider: 'tmdb',
            id: '100',
            mediaType: 'movie',
            source: 'metadata-sync',
        });

        expect(await tmdbRows(id)).toEqual([{ external_id: '100', source: 'manual' }]);
    });

    it('still lets an operator replace a manual id', async () => {
        const id = await itemWithOldManualId();

        await service.upsertExternalId(id, {
            provider: 'tmdb',
            id: '300',
            mediaType: 'movie',
            source: 'manual',
        });

        expect(await tmdbRows(id)).toEqual([{ external_id: '300', source: 'manual' }]);
    });

    it('still replaces an old non-manual id', async () => {
        const item = createTestMediaItem({ media_type: 'movie' });
        await insertTestMediaItem(sql, item);
        await service.upsertExternalId(item.id, {
            provider: 'tmdb',
            id: '100',
            mediaType: 'movie',
            source: 'migration',
        });
        await sql`UPDATE external_ids SET created_at = now() - interval '90 days' WHERE media_id = ${item.id}::uuid`;

        await service.upsertExternalId(item.id, {
            provider: 'tmdb',
            id: '200',
            mediaType: 'movie',
            source: 'scanner',
        });

        expect(await tmdbRows(item.id)).toEqual([{ external_id: '200', source: 'scanner' }]);
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../tests/integration/helpers/cleanup.js';
import { resolveMediaTmdb } from './metadata-sync-single.service.js';

describe('resolveMediaTmdb (integration)', () => {
    let sql: postgres.Sql;
    beforeAll(() => {
        sql = getTestDb();
    });
    afterAll(async () => {
        await closeTestDb();
    });
    beforeEach(async () => {
        await truncateTables(sql, TEST_TABLES.media);
    });

    it('uses the TMDB id of the item’s own media type when it also holds a stray one of another type', async () => {
        const [row] = await sql<{ id: string }[]>`
            INSERT INTO media_items (title, media_type) VALUES ('Quiet Series', 'tv') RETURNING id`;
        await sql`
            INSERT INTO external_ids (media_id, provider, external_id, media_type)
            VALUES (${row.id}, 'tmdb', '900', 'movie'), (${row.id}, 'tmdb', '70781', 'tv')`;

        const resolved = await resolveMediaTmdb(sql, row.id);

        expect(resolved?.tmdbId).toBe(70781);
    });
});

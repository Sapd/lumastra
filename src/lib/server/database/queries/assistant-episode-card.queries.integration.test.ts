// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Integration test for assistant-episode-card.queries.ts. Invented titles.
 *
 *   npm run test:integration -- src/lib/server/database/queries/assistant-episode-card.queries.integration.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../../tests/integration/helpers/cleanup.js';
import {
    generateTestUserId,
    ensureTestUser,
} from '../../../../../tests/integration/fixtures/index.js';
import { toUserId, type UserId } from '$lib/shared/user-id.js';
import { getEpisodeCardExtras } from './assistant-episode-card.queries.js';

describe('getEpisodeCardExtras (integration)', () => {
    let sql: postgres.Sql;
    let userId: UserId;

    beforeAll(() => {
        sql = getTestDb();
    });
    afterAll(async () => {
        await closeTestDb();
    });
    beforeEach(async () => {
        await truncateTables(sql, TEST_TABLES.all);
        userId = toUserId(generateTestUserId());
        await ensureTestUser(sql, userId);
    });

    async function seedEpisode(title: string): Promise<string> {
        const id = crypto.randomUUID();
        await sql`
            INSERT INTO media_items (id, title, media_type, status, has_files, runtime_seconds)
            VALUES (${id}::uuid, ${title}, 'episode', 'active', true, 2700)
        `;
        return id;
    }

    async function seedTrickplay(episodeId: string, widths: number[]): Promise<void> {
        const fileId = crypto.randomUUID();
        await sql`INSERT INTO media_files (id, file_path) VALUES (${fileId}::uuid, ${`/card/${fileId}.mkv`})`;
        for (const width of widths) {
            await sql`
                INSERT INTO trickplay_params
                    (media_item_id, file_id, width, height, interval_ms, tile_width, tile_height,
                     thumbnail_count, source)
                VALUES (${episodeId}::uuid, ${fileId}::uuid, ${width}, ${Math.round(width * 0.5625)},
                        10000, 10, 10, 270, 'local')
            `;
        }
    }

    it('reports the resume position and the trickplay width closest to 320', async () => {
        const part = await seedEpisode('Lantern Row');
        await seedTrickplay(part, [160, 480, 320]);
        await sql`
            INSERT INTO user_media_state (user_id, media_id, is_watched, resume_position_ms, runtime_ms, last_event_at)
            VALUES (${userId}, ${part}::uuid, false, 1_200_000, 2700000, NOW())
        `;
        const extras = await getEpisodeCardExtras(sql, userId, [part]);
        expect(extras.get(part)).toEqual({ resumeSeconds: 1200, trickplayWidth: 320 });
    });

    it('gives no resume for a watched episode or a peek under ten seconds, and nothing for the rest', async () => {
        const watched = await seedEpisode('Seen Row');
        const peek = await seedEpisode('Peek Row');
        const plain = await seedEpisode('Plain Row');
        await sql`
            INSERT INTO user_media_state (user_id, media_id, is_watched, resume_position_ms, runtime_ms, last_event_at)
            VALUES (${userId}, ${watched}::uuid, true, 1_200_000, 2700000, NOW()),
                   (${userId}, ${peek}::uuid, false, 4000, 2700000, NOW())
        `;
        const extras = await getEpisodeCardExtras(sql, userId, [watched, peek, plain]);
        expect(extras.size).toBe(0);
    });

    it('skips the user state when there is no user', async () => {
        const part = await seedEpisode('Shared Row');
        await seedTrickplay(part, [320]);
        await sql`
            INSERT INTO user_media_state (user_id, media_id, is_watched, resume_position_ms, runtime_ms, last_event_at)
            VALUES (${userId}, ${part}::uuid, false, 1_200_000, 2700000, NOW())
        `;
        const extras = await getEpisodeCardExtras(sql, null, [part]);
        expect(extras.get(part)).toEqual({ trickplayWidth: 320 });
    });
});

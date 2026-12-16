// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * analyze_viewing_history against a real database: an episode session is
 * reported under its series title, with the episode as its own field.
 * Example titles are invented.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../../tests/integration/helpers/cleanup.js';
import {
    createTestMediaItem,
    insertTestMediaItem,
    generateTestUserId,
    ensureTestUser,
} from '../../../../../tests/integration/fixtures/index.js';
import { analyzeViewingHistoryTool } from './analyze-viewing-history.tool.js';
import type { AssistantToolContext } from './types.js';
import type { SearchAccessContext } from '$lib/server/utils/search-access-context';

const accessCtx: SearchAccessContext = {
    username: 'viewer',
    deniedGroupIds: null,
    ageRating: null,
    liveTvAllowed: true,
    showUnavailableMedia: true,
};

describe('analyze_viewing_history (integration)', () => {
    let sql: postgres.Sql;

    beforeAll(() => {
        sql = getTestDb();
    });
    afterAll(async () => {
        await closeTestDb();
    });
    beforeEach(async () => {
        await truncateTables(sql, TEST_TABLES.all);
    });

    async function session(
        userId: string,
        mediaId: string,
        mediaType: string,
        title: string,
    ): Promise<void> {
        await sql`
            INSERT INTO watch_history (
                user_id, media_type, source_service, title,
                session_start_time, session_end_time, actual_watch_time_seconds,
                completion_percentage, status, media_id
            ) VALUES (
                ${userId}, ${mediaType}, 'lumastra', ${title},
                NOW() - interval '1 hour', NOW(), 600,
                40, 'abandoned', ${mediaId}::uuid
            )`;
    }

    it('names the series for an episode session and the film for a film session', async () => {
        const userId = generateTestUserId();
        await ensureTestUser(sql, userId);

        const series = createTestMediaItem({ media_type: 'tv', title: 'The Long Harbour' });
        await insertTestMediaItem(sql, series);
        const season = createTestMediaItem({
            media_type: 'season',
            title: 'Season 2',
            parent_id: series.id,
        });
        await insertTestMediaItem(sql, season);
        const episode = createTestMediaItem({
            media_type: 'episode',
            title: 'The Lighthouse Bet',
            parent_id: season.id,
        });
        await insertTestMediaItem(sql, episode);
        await sql`UPDATE media_items SET season_number = 2, episode_number = 5 WHERE id = ${episode.id}::uuid`;
        const film = createTestMediaItem({ media_type: 'movie', title: 'Glass Orchard' });
        await insertTestMediaItem(sql, film);

        await session(userId, episode.id, 'episode', 'The Lighthouse Bet');
        await session(userId, film.id, 'movie', 'Glass Orchard');

        const ctx = { sql, userId, accessCtx } as unknown as AssistantToolContext;
        const result = await analyzeViewingHistoryTool.execute(
            { mode: 'abandoned', limit: 10 },
            ctx,
        );
        const parsed = JSON.parse(result.summaryForModel) as {
            results: Array<{
                title: string;
                episode?: { title: string; season?: number; number?: number };
            }>;
        };

        const bySeries = parsed.results.find((r) => r.title === 'The Long Harbour');
        expect(bySeries?.episode).toEqual({ title: 'The Lighthouse Bet', season: 2, number: 5 });
        const byFilm = parsed.results.find((r) => r.title === 'Glass Orchard');
        expect(byFilm).toBeDefined();
        expect(byFilm?.episode).toBeUndefined();
        // The episode title is no longer reported as a title of its own.
        expect(parsed.results.some((r) => r.title === 'The Lighthouse Bet')).toBe(false);
    });
});

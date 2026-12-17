// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A series the user has started counts as seen for the assistant: its own
 * `user_media_state` row stays `is_watched = false` until the last episode.
 * Titles are invented.
 *
 *   npm run test:integration -- src/lib/server/database/queries/assistant-seen.fragment.integration.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../../tests/integration/helpers/cleanup.js';
import {
    generateTestUserId,
    ensureTestUser,
    createTestExternalIds,
    insertTestExternalIds,
} from '../../../../../tests/integration/fixtures/index.js';
import { toUserId, type UserId } from '$lib/shared/user-id.js';
import { unrestrictedAccess } from './builders/media-access-boundary.js';
import { findMediaByConstraints, searchMediaByTitle } from './assistant-rag.queries.js';

describe('assistant seen state of series (integration)', () => {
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

    async function seedSeries(title: string, tmdbId: number): Promise<string[]> {
        const seriesId = crypto.randomUUID();
        await sql`
            INSERT INTO media_items (id, title, media_type, status, has_files)
            VALUES (${seriesId}::uuid, ${title}, 'tv', 'active', true)
        `;
        await insertTestExternalIds(
            sql,
            createTestExternalIds(seriesId, { tmdbId, mediaType: 'tv' }),
        );
        const seasonId = crypto.randomUUID();
        await sql`
            INSERT INTO media_items (id, title, media_type, status, parent_id, season_number, has_files)
            VALUES (${seasonId}::uuid, ${`${title} S1`}, 'season', 'active', ${seriesId}::uuid, 1, true)
        `;
        const eps: string[] = [];
        for (const n of [1, 2, 3]) {
            const id = crypto.randomUUID();
            eps.push(id);
            await sql`
                INSERT INTO media_items (id, title, media_type, status, parent_id, season_number, episode_number, has_files)
                VALUES (${id}::uuid, ${`${title} ${n}`}, 'episode', 'active', ${seasonId}::uuid, 1, ${n}, true)
            `;
        }
        return [seriesId, ...eps];
    }

    async function state(mediaId: string, watched: boolean, resumeMs: number | null) {
        await sql`
            INSERT INTO user_media_state (user_id, media_id, is_watched, resume_position_ms, last_watched_at)
            VALUES (${userId}, ${mediaId}::uuid, ${watched}, ${resumeMs ?? 0}, NOW())
        `;
    }

    const byTitle = async (title: string) => {
        const [row] = await searchMediaByTitle(sql, {
            title,
            userId,
            access: unrestrictedAccess(),
        });
        return row;
    };

    it('marks a series with a watched episode as watched and in progress', async () => {
        const [series, ep1] = await seedSeries('Lantern Cove Chronicle', 910001);
        await state(series, false, null);
        await state(ep1, true, null);
        expect(await byTitle('Lantern Cove Chronicle')).toMatchObject({
            watched: true,
            in_progress: true,
        });
    });

    it('counts a part-watched episode as started', async () => {
        const [, , ep2] = await seedSeries('Quiet Orchard', 910002);
        await state(ep2, false, 600_000);
        expect(await byTitle('Quiet Orchard')).toMatchObject({ watched: true, in_progress: true });
    });

    it('leaves an untouched series unwatched and a finished one not in progress', async () => {
        await seedSeries('Fresh Meadow', 910003);
        const [done] = await seedSeries('Finished Meadow', 910004);
        await state(done, true, null);
        expect(await byTitle('Fresh Meadow')).toMatchObject({ watched: false, in_progress: false });
        expect(await byTitle('Finished Meadow')).toMatchObject({
            watched: true,
            in_progress: false,
        });
    });

    it('has no user state without a user', async () => {
        await seedSeries('Anonymous Dune', 910005);
        const [row] = await searchMediaByTitle(sql, {
            title: 'Anonymous Dune',
            access: unrestrictedAccess(),
        });
        expect(row.watched).toBeNull();
    });

    it('watched:false drops a started series from constraint searches', async () => {
        const [, ep1] = await seedSeries('Started Reef', 910006);
        await seedSeries('Unseen Reef', 910007);
        await state(ep1, true, null);
        const rows = await findMediaByConstraints(sql, {
            userId,
            access: unrestrictedAccess(),
            watched: false,
            limit: 10,
        } as never);
        const titles = rows.map((r) => r.title);
        expect(titles).toContain('Unseen Reef');
        expect(titles).not.toContain('Started Reef');
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Integration tests for recent-unwatched-episodes.queries.ts against the real
 * test database. Example titles are invented.
 *
 *   npm run test:integration -- src/lib/server/database/queries/recent-unwatched-episodes.queries.integration.test.ts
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
import {
    denyAllAccess,
    restrictedAccess,
    unrestrictedAccess,
} from './builders/media-access-boundary.js';
import { listRecentUnwatchedEpisodes } from './recent-unwatched-episodes.queries.js';

function relativeDate(deltaDays: number): string {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return d.toISOString().split('T')[0];
}

interface SeedEpisode {
    season?: number;
    episode: number;
    /** Days ago it aired; null = no premiere date. */
    airedDaysAgo?: number | null;
    /** Days ago it was added to the library; default 400 (long ago). */
    addedDaysAgo?: number;
    hasFiles?: boolean;
    title?: string;
}

describe('recent-unwatched-episodes queries (integration)', () => {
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

    /** A series with one old, watched episode (so the user "follows" it) plus `episodes`. */
    async function seedSeries(
        title: string,
        episodes: SeedEpisode[],
        opts: { ageRating?: number | null; followed?: boolean } = {},
    ): Promise<{ seriesId: string; ids: Map<number, string>; watchedId: string }> {
        const seriesId = crypto.randomUUID();
        const seasonId = crypto.randomUUID();
        await sql`
            INSERT INTO media_items (id, title, media_type, status, has_files, age_rating)
            VALUES (${seriesId}::uuid, ${title}, 'tv', 'active', true, ${opts.ageRating ?? null})
        `;
        await sql`
            INSERT INTO media_items (id, title, media_type, status, parent_id, season_number, has_files)
            VALUES (${seasonId}::uuid, ${`${title} S1`}, 'season', 'active', ${seriesId}::uuid, 1, true)
        `;
        const insert = async (
            ep: SeedEpisode & { episode: number },
            added: number,
        ): Promise<string> => {
            const id = crypto.randomUUID();
            const premiere = ep.airedDaysAgo == null ? null : relativeDate(-ep.airedDaysAgo);
            await sql`
                INSERT INTO media_items
                    (id, title, media_type, status, parent_id, season_number, episode_number,
                     sort_order, premiere_date, has_files, library_added_at, created_at)
                VALUES (${id}::uuid, ${ep.title ?? `${title} ${ep.episode}`}, 'episode', 'active',
                        ${seasonId}::uuid, 1, ${ep.episode}, ${ep.episode}, ${premiere},
                        ${ep.hasFiles ?? true},
                        NOW() - make_interval(days => ${added}::int),
                        NOW() - make_interval(days => ${added}::int))
            `;
            return id;
        };
        // Episode 0 of season 1 is the old watched one (never "recent").
        const watchedId = await insert({ episode: 99, airedDaysAgo: 300 }, 400);
        if (opts.followed !== false) await markWatched(watchedId, userId);
        const ids = new Map<number, string>();
        for (const ep of episodes) {
            ids.set(ep.episode, await insert(ep, ep.addedDaysAgo ?? 400));
        }
        return { seriesId, ids, watchedId };
    }

    async function markWatched(episodeId: string, user: UserId): Promise<void> {
        await sql`
            INSERT INTO user_media_state
                (user_id, media_id, is_watched, first_watched_at, last_watched_at, last_event_source)
            VALUES (${user}, ${episodeId}::uuid, true, NOW(), NOW(), 'lumastra-user-mark')
        `;
    }

    async function placeInGroup(episodeId: string, groupId: string): Promise<void> {
        await sql`INSERT INTO library_groups (id, name) VALUES (${groupId}::uuid, 'Recent Denied Group')`;
        const fileId = crypto.randomUUID();
        await sql`INSERT INTO media_files (id, file_path, library_group_id)
                  VALUES (${fileId}::uuid, ${`/recent/${episodeId}.mkv`}, ${groupId}::uuid)`;
        await sql`INSERT INTO media_file_items (file_id, media_item_id, is_default, sort_order)
                  VALUES (${fileId}::uuid, ${episodeId}::uuid, true, 0)`;
    }

    const list = (over: Partial<Parameters<typeof listRecentUnwatchedEpisodes>[1]> = {}) =>
        listRecentUnwatchedEpisodes(sql, { userId, access: unrestrictedAccess(), ...over });

    it('returns an unwatched recent episode of a series the user is caught up on', async () => {
        const s = await seedSeries('The Long Harbour', [
            { episode: 1, airedDaysAgo: 2, title: 'Slack Water' },
        ]);
        const result = await list();
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({ seriesId: s.seriesId, seriesTitle: 'The Long Harbour' });
        expect(result[0].episodes).toEqual([
            expect.objectContaining({
                id: s.ids.get(1),
                seasonNumber: 1,
                episodeNumber: 1,
                title: 'Slack Water',
                premiereDate: relativeDate(-2),
            }),
        ]);
    });

    it('also returns an episode added to the library recently although it aired long ago', async () => {
        const s = await seedSeries('Gap Harbour', [
            { episode: 1, airedDaysAgo: 200, addedDaysAgo: 3 },
        ]);
        const result = await list();
        expect(result[0].episodes.map((e) => e.id)).toEqual([s.ids.get(1)]);
        expect(result[0].episodes[0].addedDate).toBe(relativeDate(-3));
    });

    it('excludes a watched episode', async () => {
        const s = await seedSeries('Watched Harbour', [
            { episode: 1, airedDaysAgo: 1 },
            { episode: 2, airedDaysAgo: 2 },
        ]);
        await markWatched(s.ids.get(1)!, userId);
        const result = await list();
        expect(result[0].episodes.map((e) => e.id)).toEqual([s.ids.get(2)]);
    });

    it('excludes an episode without a file', async () => {
        await seedSeries('Empty Harbour', [{ episode: 1, airedDaysAgo: 1, hasFiles: false }]);
        expect(await list()).toEqual([]);
    });

    it('excludes episodes older than 14 days on both dates', async () => {
        await seedSeries('Old Harbour', [
            { episode: 1, airedDaysAgo: 15, addedDaysAgo: 30 },
            { episode: 2, airedDaysAgo: null, addedDaysAgo: 20 },
        ]);
        expect(await list()).toEqual([]);
    });

    it('excludes series the user has not started', async () => {
        await seedSeries('Stranger Harbour', [{ episode: 1, airedDaysAgo: 1 }], {
            followed: false,
        });
        expect(await list()).toEqual([]);
    });

    it("ignores another user's watch state, in both directions", async () => {
        const other = toUserId(generateTestUserId());
        await ensureTestUser(sql, other);
        // The caller follows nothing; the other user follows it and watched episode 1.
        const s = await seedSeries('Shared Harbour', [{ episode: 1, airedDaysAgo: 1 }], {
            followed: false,
        });
        await markWatched(s.watchedId, other);
        await markWatched(s.ids.get(1)!, other);
        expect(await list()).toEqual([]);
        // Once the caller follows it, the other user's watched flag does not hide the episode.
        await markWatched(s.watchedId, userId);
        const result = await list();
        expect(result[0].episodes.map((e) => e.id)).toEqual([s.ids.get(1)]);
    });

    it('excludes a library group the caller may not see', async () => {
        const s = await seedSeries('Denied Harbour', [{ episode: 1, airedDaysAgo: 1 }]);
        const groupId = crypto.randomUUID();
        await placeInGroup(s.ids.get(1)!, groupId);
        expect(await list()).toHaveLength(1);
        const denied = restrictedAccess({
            deniedGroupIds: [groupId],
            maxAgeRating: null,
            allowUnrated: true,
        });
        expect(await list({ access: denied })).toEqual([]);
        expect(await list({ access: denyAllAccess() })).toEqual([]);
    });

    it('excludes a series above the age limit', async () => {
        await seedSeries('Grown Up Harbour', [{ episode: 1, airedDaysAgo: 1 }], { ageRating: 16 });
        const kid = restrictedAccess({
            deniedGroupIds: [],
            maxAgeRating: 6,
            allowUnrated: false,
        });
        expect(await list({ access: kid })).toEqual([]);
        expect(await list()).toHaveLength(1);
    });

    it('excludes a series muted in the calendar', async () => {
        const s = await seedSeries('Muted Harbour', [{ episode: 1, airedDaysAgo: 1 }]);
        expect(await list({ excludedSeriesIds: [s.seriesId] })).toEqual([]);
        expect(await list({ excludedSeriesIds: [] })).toHaveLength(1);
    });

    it('caps episodes per series and series, newest first, and counts the rest', async () => {
        await seedSeries(
            'Busy Harbour',
            [1, 2, 3, 4, 5, 6, 7].map((n) => ({ episode: n, airedDaysAgo: n })),
        );
        const result = await list({ maxEpisodesPerSeries: 5 });
        expect(result[0].episodes.map((e) => e.episodeNumber)).toEqual([1, 2, 3, 4, 5]);
        expect(result[0].moreEpisodes).toBe(2);

        await seedSeries('Second Harbour', [{ episode: 1, airedDaysAgo: 0 }]);
        const capped = await list({ maxSeries: 1 });
        expect(capped).toHaveLength(1);
        expect(capped[0].seriesTitle).toBe('Second Harbour');
    });
    it('ranks freshly aired episodes before back catalogue that was only added lately', async () => {
        // Added today, aired long ago: arrived in the library, is not new.
        const catalogue = await seedSeries('Archive Harbour', [
            { episode: 1, airedDaysAgo: 400, addedDaysAgo: 0 },
            { episode: 2, airedDaysAgo: 400, addedDaysAgo: 0 },
        ]);
        // Aired yesterday, added yesterday.
        const fresh = await seedSeries('Fresh Harbour', [
            { episode: 1, airedDaysAgo: 1, addedDaysAgo: 1 },
        ]);
        const result = await list();
        expect(result.map((g) => g.seriesId)).toEqual([fresh.seriesId, catalogue.seriesId]);
        expect(result[0].episodes[0].airedRecently).toBe(true);
        expect(result[1].episodes.every((e) => e.airedRecently === false)).toBe(true);
    });

    it('lists a freshly aired episode before back catalogue inside one series', async () => {
        const s = await seedSeries('Mixed Harbour', [
            { episode: 1, airedDaysAgo: 400, addedDaysAgo: 0 },
            { episode: 2, airedDaysAgo: 3, addedDaysAgo: 3 },
        ]);
        const result = await list();
        expect(result[0].episodes.map((e) => e.id)).toEqual([s.ids.get(2), s.ids.get(1)]);
        expect(result[0].episodes.map((e) => e.airedRecently)).toEqual([true, false]);
    });
});

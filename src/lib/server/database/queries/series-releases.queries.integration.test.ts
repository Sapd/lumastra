// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Integration tests for `listWatchedSeriesReleases` (the "what comes out for me
 * this week" calendar) against the real test database. Titles are invented.
 *
 * The clock is fixed at noon UTC on 2026-12-16, so "today" is the 16th in
 * every zone a test host can be in, and the 7-day window is 12-16 .. 12-23.
 *
 *   npm run test:integration -- src/lib/server/database/queries/series-releases.queries.integration.test.ts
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
    type MediaAccessBoundary,
} from './builders/media-access-boundary.js';
import { NO_EXCLUSIONS } from '$lib/server/utils/excluded-series-match.js';
import { listWatchedSeriesReleases, realEpisodeTitle } from './series-progress.queries.js';

const NOW = new Date('2026-12-16T12:00:00Z');
const DAY_MS = 86_400_000;

/** `YYYY-MM-DD`, `delta` days from the fixed today (2026-12-16). */
function day(delta: number): string {
    return new Date(Date.UTC(2026, 11, 16 + delta)).toISOString().split('T')[0];
}

interface SeedEpisode {
    season?: number;
    episode: number;
    title?: string;
    hasFiles?: boolean;
    /** Days from the fixed today; null = no date. */
    on: number | null;
}

interface SeededSeries {
    seriesId: string;
    ids: Map<number, string>;
}

describe('listWatchedSeriesReleases (integration)', () => {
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
        await sql`DELETE FROM upcoming_releases`;
        userId = toUserId(generateTestUserId());
        await ensureTestUser(sql, userId);
    });

    async function seedSeries(
        title: string,
        episodes: SeedEpisode[],
        opts: { ageRating?: number | null } = {},
    ): Promise<SeededSeries> {
        const seriesId = crypto.randomUUID();
        await sql`
            INSERT INTO media_items (id, title, media_type, status, has_files, age_rating)
            VALUES (${seriesId}::uuid, ${title}, 'tv', 'active', true, ${opts.ageRating ?? null})
        `;
        const seasons = new Map<number, string>();
        const ids = new Map<number, string>();
        for (const ep of episodes) {
            const seasonNumber = ep.season ?? 1;
            let seasonId = seasons.get(seasonNumber);
            if (!seasonId) {
                seasonId = crypto.randomUUID();
                seasons.set(seasonNumber, seasonId);
                await sql`
                    INSERT INTO media_items
                        (id, title, media_type, status, parent_id, season_number, has_files)
                    VALUES (${seasonId}::uuid, ${`${title} S${seasonNumber}`}, 'season', 'active',
                            ${seriesId}::uuid, ${seasonNumber}, true)
                `;
            }
            const id = crypto.randomUUID();
            ids.set(ep.episode, id);
            await sql`
                INSERT INTO media_items
                    (id, title, media_type, status, parent_id, season_number, episode_number,
                     sort_order, premiere_date, has_files, runtime_seconds)
                VALUES (${id}::uuid, ${ep.title ?? `${title} ${seasonNumber}x${ep.episode}`},
                        'episode', 'active', ${seasonId}::uuid, ${seasonNumber}, ${ep.episode},
                        ${ep.episode}, ${ep.on === null ? null : day(ep.on)},
                        ${ep.hasFiles ?? false}, 2700)
            `;
        }
        return { seriesId, ids };
    }

    /** A watched episode, `daysBefore` days before the fixed clock. */
    async function watched(episodeId: string, daysBefore: number): Promise<void> {
        const at = new Date(NOW.getTime() - daysBefore * DAY_MS);
        await sql`
            INSERT INTO user_media_state
                (user_id, media_id, is_watched, first_watched_at, last_watched_at, last_event_source)
            VALUES (${userId}, ${episodeId}::uuid, true, ${at}, ${at}, 'lumastra-user-mark')
        `;
    }

    async function partlyWatched(episodeId: string, daysBefore: number): Promise<void> {
        const at = new Date(NOW.getTime() - daysBefore * DAY_MS);
        await sql`
            INSERT INTO user_media_state
                (user_id, media_id, is_watched, resume_position_ms, runtime_ms, last_event_at)
            VALUES (${userId}, ${episodeId}::uuid, false, 600000, 2700000, ${at})
        `;
    }

    async function placeInGroup(episodeIds: string[], groupId: string): Promise<void> {
        await sql`INSERT INTO library_groups (id, name) VALUES (${groupId}::uuid, 'Releases Denied Group')`;
        for (const episodeId of episodeIds) {
            const fileId = crypto.randomUUID();
            await sql`INSERT INTO media_files (id, file_path, library_group_id)
                      VALUES (${fileId}::uuid, ${`/releases/${episodeId}.mkv`}, ${groupId}::uuid)`;
            await sql`INSERT INTO media_file_items (file_id, media_item_id, is_default, sort_order)
                      VALUES (${fileId}::uuid, ${episodeId}::uuid, true, 0)`;
        }
    }

    const list = (
        overrides: Partial<Parameters<typeof listWatchedSeriesReleases>[1]> = {},
        access: MediaAccessBoundary = unrestrictedAccess(),
    ) =>
        listWatchedSeriesReleases(sql, {
            userId,
            access,
            daysAhead: 7,
            daysBack: 2,
            watchedWithinDays: 30,
            limit: 20,
            now: NOW,
            ...overrides,
        });

    /** A followed series: one watched episode 5 days ago, then the given episodes. */
    async function followed(title: string, episodes: SeedEpisode[]): Promise<SeededSeries> {
        const s = await seedSeries(title, [{ episode: 1, on: -60, hasFiles: true }, ...episodes]);
        await watched(s.ids.get(1)!, 5);
        return s;
    }

    it('lists announced and just-released episodes of followed series, soonest first', async () => {
        const a = await followed('Harbour Lights', [
            { episode: 2, on: 3, title: 'The Tide Turns' },
            { episode: 3, on: -1, hasFiles: true, title: 'Low Water' },
        ]);
        const b = await followed('Glass Orchard', [{ episode: 2, on: 0, hasFiles: true }]);

        const rows = await list();

        expect(rows.map((r) => [r.seriesTitle, r.episodeNumber, r.date])).toEqual([
            ['Harbour Lights', 3, day(-1)],
            ['Glass Orchard', 2, day(0)],
            ['Harbour Lights', 2, day(3)],
        ]);
        expect(rows[0]).toMatchObject({
            seriesId: a.seriesId,
            episodeId: a.ids.get(3),
            released: true,
            available: true,
            title: 'Low Water',
        });
        expect(rows[1]).toMatchObject({ seriesId: b.seriesId, released: true, available: true });
        // Announced, not out yet, and not in the library: no Play.
        expect(rows[2]).toMatchObject({
            released: false,
            available: false,
            title: 'The Tide Turns',
        });
    });

    it('counts 7 local days ahead and 2 back, no more', async () => {
        await followed('Edge Harbour', [
            { episode: 2, on: -3 },
            { episode: 3, on: -2 },
            { episode: 4, on: 7 },
            { episode: 5, on: 8 },
        ]);
        const rows = await list();
        expect(rows.map((r) => r.date)).toEqual([day(-2), day(7)]);
    });

    it('splits the window on the local day, not the UTC day', async () => {
        await followed('Midnight Harbour', [
            { episode: 2, on: 0 },
            { episode: 3, on: 1 },
        ]);
        // 23:30 UTC on the 15th is 00:30 on the 16th in Berlin: the 15th counts as yesterday
        // and "today" is the 16th, so day(0) is released and day(7) is the end of the window.
        const saved = process.env.TZ;
        process.env.TZ = 'Europe/Berlin';
        try {
            const late = new Date('2026-12-15T23:30:00Z');
            const rows = await list({ now: late, daysBack: 0, daysAhead: 0 });
            expect(rows.map((r) => [r.date, r.released])).toEqual([[day(0), true]]);
        } finally {
            if (saved === undefined) delete process.env.TZ;
            else process.env.TZ = saved;
        }
    });

    it('needs the series to be watched or started within 30 days', async () => {
        const old = await seedSeries('Old Harbour', [
            { episode: 1, on: -90, hasFiles: true },
            { episode: 2, on: 2 },
        ]);
        await watched(old.ids.get(1)!, 40);
        await seedSeries('Never Harbour', [{ episode: 1, on: 2 }]);
        const started = await seedSeries('Started Harbour', [
            { episode: 1, on: -30, hasFiles: true },
            { episode: 2, on: 2 },
        ]);
        await partlyWatched(started.ids.get(1)!, 3);
        await followed('Fresh Harbour', [{ episode: 2, on: 2 }]);

        const rows = await list();
        expect(rows.map((r) => r.seriesTitle).sort()).toEqual(['Fresh Harbour', 'Started Harbour']);
    });

    it('leaves out an episode the user has already watched', async () => {
        const s = await followed('Seen Harbour', [
            { episode: 2, on: -1, hasFiles: true },
            { episode: 3, on: 0, hasFiles: true },
        ]);
        await watched(s.ids.get(2)!, 0);
        const rows = await list();
        expect(rows.map((r) => r.episodeNumber)).toEqual([3]);
    });

    it('leaves out specials and undated episodes', async () => {
        await followed('Special Harbour', [
            { season: 0, episode: 1, on: 1 },
            { episode: 2, on: null },
            { episode: 3, on: 1 },
        ]);
        const rows = await list();
        expect(rows.map((r) => r.episodeNumber)).toEqual([3]);
    });

    it('leaves out a series the user hid from the calendar', async () => {
        const hidden = await followed('Hidden Harbour', [{ episode: 2, on: 1 }]);
        await followed('Shown Harbour', [{ episode: 2, on: 1 }]);
        const rows = await list({
            exclusions: { ...NO_EXCLUSIONS, itemIds: new Set([hidden.seriesId]) },
        });
        expect(rows.map((r) => r.seriesTitle)).toEqual(['Shown Harbour']);
    });

    it('shows nothing from a library group the caller may not see', async () => {
        const s = await followed('Denied Harbour', [{ episode: 2, on: 1, hasFiles: true }]);
        await followed('Open Harbour', [{ episode: 2, on: 1 }]);
        const groupId = crypto.randomUUID();
        await placeInGroup([s.ids.get(2)!], groupId);

        const denied = restrictedAccess({
            deniedGroupIds: [groupId],
            maxAgeRating: null,
            allowUnrated: true,
        });
        expect((await list()).map((r) => r.seriesTitle).sort()).toEqual([
            'Denied Harbour',
            'Open Harbour',
        ]);
        expect((await list({}, denied)).map((r) => r.seriesTitle)).toEqual(['Open Harbour']);
        expect(await list({}, denyAllAccess())).toEqual([]);
        await sql`DELETE FROM library_groups WHERE id = ${groupId}::uuid`;
    });

    it('applies the age filter', async () => {
        const adult = await seedSeries(
            'Adult Harbour',
            [
                { episode: 1, on: -60, hasFiles: true },
                { episode: 2, on: 1 },
            ],
            { ageRating: 18 },
        );
        await watched(adult.ids.get(1)!, 5);
        await followed('Family Harbour', [{ episode: 2, on: 1 }]);

        const limited = restrictedAccess({
            deniedGroupIds: [],
            maxAgeRating: 12,
            allowUnrated: true,
        });
        expect((await list({}, limited)).map((r) => r.seriesTitle)).toEqual(['Family Harbour']);
        expect(await list()).toHaveLength(2);
    });

    it('gives a real title and drops a placeholder one', async () => {
        await followed('Title Harbour', [
            { episode: 2, on: 1, title: 'Episode 2' },
            { episode: 3, on: 2, title: 'TBA' },
            { episode: 4, on: 3, title: 'Folge 4' },
            { episode: 5, on: 4, title: 'The Long Dark' },
        ]);
        const rows = await list();
        expect(rows.map((r) => r.title)).toEqual([null, null, null, 'The Long Dark']);
    });

    it('caps the rows', async () => {
        await followed('Drop Harbour', [
            { episode: 2, on: 1 },
            { episode: 3, on: 1 },
            { episode: 4, on: 1 },
        ]);
        expect(await list({ limit: 2 })).toHaveLength(2);
    });
});

describe('realEpisodeTitle', () => {
    it('keeps a real title and drops placeholders', () => {
        expect(realEpisodeTitle('The Long Dark')).toBe('The Long Dark');
        expect(realEpisodeTitle('  Low Water ')).toBe('Low Water');
        for (const placeholder of ['Episode 9', 'episode 12', 'Folge 3', 'TBA', 'tbd', '', null]) {
            expect(realEpisodeTitle(placeholder)).toBeNull();
        }
    });
});

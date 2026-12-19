// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Invented list ids, names and titles only. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type postgres from 'postgres';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
import type { SearchAccessContext } from '$lib/server/utils/search-access-context.js';

const loadCards = vi.fn();
const loadItems = vi.fn();
const loadWatched = vi.fn();
const loadCounts = vi.fn();

const DEFS = [
    { list_id: 'harbour-movies', name: '🔴 Harbour Plus Movies' },
    { list_id: 'harbour-shows', name: '🔴 Harbour Plus Shows' },
    { list_id: 'lantern-movies', name: '🟣 Lantern Movies' },
    { list_id: 'lantern-shows', name: '🟣 Lantern Shows' },
    { list_id: 'rising', name: '🔥 Rising Now' },
    { list_id: 'quiet', name: '🌙 Quiet Hours' },
];

vi.mock('$lib/server/ai/list-sync.js', () => ({ CURATED_LISTS: DEFS }));
vi.mock('$lib/server/utils/logger', () => ({
    Logger: { for: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) },
}));
vi.mock('./curated-list-cards.js', () => ({
    curatedCardKey: (m: { title: string }) => m.title,
    loadCuratedListCards: (...a: unknown[]) => loadCards(...a),
    loadGroupItems: (...a: unknown[]) => loadItems(...a),
    loadWatchedKeys: (...a: unknown[]) => loadWatched(...a),
    loadListCounts: (...a: unknown[]) => loadCounts(...a),
    // The real overlap counts watched titles; here the item list carries the count.
    watchOverlap: (items: Map<string, unknown[]>) =>
        [...items.values()].reduce((n, list) => n + list.length, 0),
}));

import { assistantTestUser } from './assistant-tools/test-context.js';
import { groupCuratedLists } from './curated-list-groups.js';
import {
    buildCuratedListRow,
    listWeight,
    orderGroups,
    OVERLAP_CAP,
    ROW_MAX_TILES,
} from './curated-list-row.js';

const sql = {} as postgres.Sql;
const accessCtx: SearchAccessContext = {
    username: 'alice',
    deniedGroupIds: null,
    ageRating: null,
    liveTvAllowed: true,
    showUnavailableMedia: true,
};
const user = assistantTestUser({ hasRequestPermission: true });
const groups = groupCuratedLists(DEFS);

const card = (n: number, extra: Partial<RecommendedMovie> = {}): RecommendedMovie => ({
    externalIds: { internal: `id-${n}` },
    title: `Title ${n}`,
    mediaType: 'movie',
    overview: '',
    genres: [],
    isAvailable: true,
    canRequest: false,
    actionUrl: `/watch/id-${n}`,
    actionType: 'watch',
    ...extra,
});
const cards = (count: number) => Array.from({ length: count }, (_, i) => card(i + 1));

const args = (over: Partial<Parameters<typeof buildCuratedListRow>[0]> = {}) => ({
    sql,
    user,
    accessCtx,
    seed: 12345,
    day: '2026-12-19',
    exclude: new Set<string>(),
    ...over,
});

beforeEach(() => {
    vi.clearAllMocks();
    loadWatched.mockResolvedValue(new Set());
    loadCounts.mockResolvedValue(new Map(DEFS.map((d) => [d.list_id, 5])));
    loadItems.mockResolvedValue(new Map());
    loadCards.mockResolvedValue(cards(5));
});

describe('orderGroups', () => {
    const none = new Map<string, number>();

    it('is the same for the same seed and day, and changes with either', () => {
        const a = orderGroups(groups, none, 1, '2026-12-19').map((g) => g.id);
        expect(orderGroups(groups, none, 1, '2026-12-19').map((g) => g.id)).toEqual(a);
        const firsts = new Set<string>();
        for (let day = 1; day <= 28; day++) {
            const d = `2026-12-${String(day).padStart(2, '0')}`;
            firsts.add(orderGroups(groups, none, 1, d)[0].id);
        }
        for (let seed = 1; seed <= 28; seed++) {
            firsts.add(orderGroups(groups, none, seed, '2026-12-19')[0].id);
        }
        expect(firsts.size).toBeGreaterThan(2);
        expect(
            orderGroups(groups, none, 1, '2026-12-19')
                .map((g) => g.id)
                .sort(),
        ).toEqual(groups.map((g) => g.id).sort());
    });

    it('weights lists by watch overlap: an overlapping list leads far more often', () => {
        const overlap = new Map([['quiet', OVERLAP_CAP]]);
        let plain = 0;
        let weighted = 0;
        for (let seed = 1; seed <= 400; seed++) {
            if (orderGroups(groups, none, seed, '2026-12-19')[0].id === 'quiet') plain++;
            if (orderGroups(groups, overlap, seed, '2026-12-19')[0].id === 'quiet') weighted++;
        }
        expect(weighted).toBeGreaterThan(plain * 2);
        // ...but the others still come up.
        expect(weighted).toBeLessThan(400);
    });

    it('caps the weight', () => {
        expect(listWeight(0)).toBe(1);
        expect(listWeight(3)).toBe(4);
        expect(listWeight(500)).toBe(1 + OVERLAP_CAP);
    });
});

describe('buildCuratedListRow', () => {
    it("returns the day's group as a row of list tiles with the cleaned name", async () => {
        const row = await buildCuratedListRow(args());
        expect(row).not.toBeNull();
        expect(['Harbour Plus', 'Lantern', 'Rising Now', 'Quiet Hours']).toContain(row!.name);
        expect(row!.tiles).toHaveLength(5);
        expect(row!.tiles.every((t) => t.kind === 'list')).toBe(true);
        expect(groups.map((g) => g.id)).toContain(row!.id);
    });

    it('is deterministic per seed and day', async () => {
        const a = await buildCuratedListRow(args());
        const b = await buildCuratedListRow(args());
        expect(b).toEqual(a);
    });

    it('takes the cards with the exclusions, the tile limit and the preloaded data', async () => {
        const exclude = new Set(['Title 9']);
        await buildCuratedListRow(args({ exclude }));
        const [, , , , opts] = loadCards.mock.calls[0];
        expect(opts).toMatchObject({ limit: ROW_MAX_TILES, exclude });
        expect(opts.watched).toBeInstanceOf(Set);
        expect(opts.itemsByList).toBeInstanceOf(Map);
    });

    it('skips a list with fewer than three usable titles and takes the next one', async () => {
        loadCards.mockResolvedValueOnce(cards(2)).mockResolvedValueOnce(cards(4));
        const row = await buildCuratedListRow(args());
        expect(loadCards).toHaveBeenCalledTimes(2);
        expect(row!.tiles).toHaveLength(4);
        const first = loadCards.mock.calls[0][3].id;
        const second = loadCards.mock.calls[1][3].id;
        expect(row!.id).toBe(second);
        expect(second).not.toBe(first);
    });

    it('passes the group itself to the loader', async () => {
        const row = await buildCuratedListRow(args());
        const group = loadCards.mock.calls[0][3];
        expect(group).toMatchObject({
            id: row!.id,
            label: expect.any(String),
            lists: expect.any(Array),
        });
    });

    it('skips groups whose lists are all empty before reading their items', async () => {
        loadCounts.mockResolvedValue(
            new Map(DEFS.map((d) => [d.list_id, d.list_id === 'quiet' ? 4 : 0])),
        );
        const row = await buildCuratedListRow(args());
        expect(row!.id).toBe('quiet');
        expect(loadItems).toHaveBeenCalledTimes(1);
        expect(loadCounts).toHaveBeenCalledTimes(1);
    });

    it('gives no row when every list is empty', async () => {
        loadCounts.mockResolvedValue(new Map());
        await expect(buildCuratedListRow(args())).resolves.toBeNull();
        expect(loadItems).not.toHaveBeenCalled();
    });

    it('does not skip anything when the counts cannot be read', async () => {
        loadCounts.mockResolvedValue(null);
        const row = await buildCuratedListRow(args());
        expect(row).not.toBeNull();
        expect(loadItems).toHaveBeenCalledTimes(groups.length);
    });

    it('returns null when no list has enough', async () => {
        loadCards.mockResolvedValue(cards(2));
        await expect(buildCuratedListRow(args())).resolves.toBeNull();
    });

    it('carries requestable posters through (the loader decides who may see them)', async () => {
        loadCards.mockResolvedValue([
            card(1),
            card(2),
            card(3, {
                isAvailable: false,
                canRequest: true,
                actionType: 'request',
                actionUrl: 'https://requests.example/movie/3',
            }),
        ]);
        const row = await buildCuratedListRow(args());
        expect(row!.tiles[2].movie).toMatchObject({ canRequest: true, actionType: 'request' });
    });

    it('gives an age-restricted profile no row and reads nothing', async () => {
        const kid = assistantTestUser({ isAgeRestricted: true, maxAgeRating: 12 });
        await expect(buildCuratedListRow(args({ user: kid }))).resolves.toBeNull();
        expect(loadCards).not.toHaveBeenCalled();
        expect(loadItems).not.toHaveBeenCalled();
    });

    it('never throws: a failing read means no row', async () => {
        loadCards.mockRejectedValue(new Error('db down'));
        await expect(buildCuratedListRow(args())).resolves.toBeNull();
    });

    it('leans towards the list the user watched from', async () => {
        // The mocked overlap is the number of items: "quiet" has the most.
        loadItems.mockImplementation(async (group: { id: string }) =>
            group.id === 'quiet'
                ? new Map([['quiet', Array.from({ length: OVERLAP_CAP }, (_, i) => i)]])
                : new Map(),
        );
        let quiet = 0;
        const runs = 60;
        for (let seed = 1; seed <= runs; seed++) {
            const row = await buildCuratedListRow(args({ seed }));
            if (row?.id === 'quiet') quiet++;
        }
        // Equal weights would give about runs / 4 groups = 15; with weight 9 of 12 it is far more.
        expect(quiet).toBeGreaterThan(runs / 2);
    });
});

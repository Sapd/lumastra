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

const DEFS = vi.hoisted(() => [
    { list_id: 'harbour-movies', name: '🔴 Harbour Plus Movies' },
    { list_id: 'harbour-shows', name: '🔴 Harbour Plus Shows' },
    { list_id: 'lantern-movies', name: '🟣 Lantern Movies' },
    { list_id: 'lantern-shows', name: '🟣 Lantern Shows' },
    { list_id: 'rising', name: '🔥 Rising Now' },
    { list_id: 'quiet', name: '🌙 Quiet Hours' },
]);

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
    alternateKinds,
    buildCuratedListRow,
    loadChoiceTiles,
    listWeight,
    MIXED_ID,
    mixCards,
    SERVICES_CHECKED,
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
        expect(['Mixed', 'Harbour Plus', 'Lantern', 'Rising Now', 'Quiet Hours']).toContain(
            row!.name,
        );
        expect(row!.tiles).toHaveLength(5);
        expect(row!.tiles.every((t) => t.kind === 'list')).toBe(true);
        expect([MIXED_ID, ...groups.map((g) => g.id)]).toContain(row!.id);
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

    it('skips a list with fewer than three usable titles', async () => {
        loadCards.mockImplementation(async (_s, _u, _a, group: { id: string }) =>
            group.id === 'quiet' ? cards(2) : cards(4),
        );
        const row = await buildCuratedListRow(args());
        expect(row!.choices!.map((c) => c.id)).not.toContain('quiet');
        expect(row!.id).not.toBe('quiet');
        expect(row!.tiles.length).toBeGreaterThanOrEqual(3);
    });

    it('passes the group itself to the loader', async () => {
        await buildCuratedListRow(args());
        const group = loadCards.mock.calls[0][3];
        expect(group).toMatchObject({ label: expect.any(String), lists: expect.any(Array) });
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
        expect(quiet).toBeGreaterThan(runs * 0.4);
    });
});

/** Cards named after their service, so the blend's order is readable. */
const served = (name: string, count: number): RecommendedMovie[] =>
    Array.from({ length: count }, (_, i) =>
        card(i, { title: `${name} ${i + 1}`, externalIds: { internal: `${name}-${i + 1}` } }),
    );

describe('choices (the pills)', () => {
    const byGroup = (counts: Record<string, number>) =>
        loadCards.mockImplementation(async (_s, _u, _a, group: { id: string }) =>
            served(group.id, counts[group.id] ?? 5),
        );

    it('lists the blend first, then the qualifying services in rotation order', async () => {
        byGroup({ quiet: 2 });
        const row = await buildCuratedListRow(args());
        const ids = row!.choices!.map((c) => c.id);
        expect(ids[0]).toBe(MIXED_ID);
        expect(ids.slice(1).sort()).toEqual(['harbour', 'lantern', 'rising']);
        // The services come in the order of the day's rotation.
        const rotation = orderGroups(groups, new Map(), 12345, '2026-12-19')
            .map((g) => g.id)
            .filter((id) => id !== 'quiet');
        expect(ids.slice(1)).toEqual(rotation);
        expect(row!.choices!.find((c) => c.id === 'harbour')!.name).toBe('Harbour Plus');
    });

    it('offers no blend when only one service qualifies', async () => {
        byGroup({ harbour: 0, lantern: 0, rising: 0 });
        const row = await buildCuratedListRow(args());
        expect(row!.choices).toEqual([{ id: 'quiet', name: 'Quiet Hours' }]);
        expect(row!.id).toBe('quiet');
    });

    it('checks every service, so generic lists never crowd one out', async () => {
        const extra = [1, 2, 3, 4].map((n) => ({ list_id: `extra-${n}`, name: `Extra ${n}` }));
        DEFS.push(...extra);
        try {
            loadCounts.mockResolvedValue(new Map(DEFS.map((d) => [d.list_id, 5])));
            const row = await buildCuratedListRow(args());
            expect(SERVICES_CHECKED).toBeGreaterThanOrEqual(8);
            expect(loadCards).toHaveBeenCalledTimes(8);
            expect(new Set(loadCards.mock.calls.map((c) => c[3].id)).size).toBe(8);
            // 8 services + the blend.
            expect(row!.choices).toHaveLength(9);
            expect(loadItems).toHaveBeenCalledTimes(8);
        } finally {
            DEFS.splice(DEFS.length - extra.length, extra.length);
        }
    });

    it('selects the pick of the rotation: the blend or a service, and the row is its tiles', async () => {
        byGroup({});
        for (let seed = 1; seed <= 20; seed++) {
            const row = await buildCuratedListRow(args({ seed }));
            const first = orderGroups(
                [{ id: MIXED_ID, label: 'Mixed', lists: [] }, ...groups],
                new Map(),
                seed,
                '2026-12-19',
            )[0].id;
            // All weights are equal here but the blend's average is too, so the order matches.
            expect(row!.id).toBe(first);
            if (row!.id === MIXED_ID) expect(row!.tiles.every((t) => t.source)).toBe(true);
            else expect(row!.tiles.every((t) => t.source === undefined)).toBe(true);
        }
    });

    it('preselects a different choice on a different day for the same seed', async () => {
        byGroup({});
        const picks = new Set<string>();
        for (let day = 1; day <= 28; day++) {
            const row = await buildCuratedListRow(
                args({ seed: 777, day: `2026-12-${String(day).padStart(2, '0')}` }),
            );
            picks.add(row!.id);
        }
        expect(picks.size).toBeGreaterThan(1);
    });

    it('lets the blend be the pick on some days and a single service on others', async () => {
        byGroup({});
        const picks = new Set<string>();
        for (let seed = 1; seed <= 40; seed++) {
            picks.add((await buildCuratedListRow(args({ seed })))!.id === MIXED_ID ? 'mixed' : 's');
        }
        expect(picks).toEqual(new Set(['mixed', 's']));
    });

    it("weights the blend by the average of the services' weights", async () => {
        // Overlap only on one of four services: the blend's weight is (1+1+1+9)/4 = 3.
        loadItems.mockImplementation(async (group: { id: string }) =>
            group.id === 'quiet'
                ? new Map([['quiet', Array.from({ length: OVERLAP_CAP }, (_, i) => i)]])
                : new Map(),
        );
        byGroup({});
        let blend = 0;
        let plain = 0;
        for (let seed = 1; seed <= 120; seed++) {
            if ((await buildCuratedListRow(args({ seed })))!.id === MIXED_ID) blend++;
        }
        loadItems.mockResolvedValue(new Map());
        for (let seed = 1; seed <= 120; seed++) {
            if ((await buildCuratedListRow(args({ seed })))!.id === MIXED_ID) plain++;
        }
        // Weight 3 of 15 (0.2) against 1 of 5 (0.2): about the same, far from the quiet list's 0.6.
        expect(Math.abs(blend - plain)).toBeLessThan(25);
        expect(blend).toBeLessThan(60);
    });
});

describe('mixCards', () => {
    const q = (id: string, label: string, cardsOf: RecommendedMovie[]) => ({
        group: { id, label, lists: [] },
        cards: cardsOf,
    });

    it('takes one title of each service in turn, names the service and removes duplicates', () => {
        const shared = card(99, { title: 'Shared', externalIds: { internal: 'shared' } });
        const tiles = mixCards([
            q('a', 'Alpha', [shared, ...served('a', 3)]),
            q('b', 'Beta', [shared, ...served('b', 3)]),
        ])!;
        expect(tiles.map((t) => `${t.movie.title}|${t.source}`)).toEqual([
            'Shared|Alpha',
            'a 1|Alpha',
            'b 1|Beta',
            'a 2|Alpha',
            'b 2|Beta',
            'a 3|Alpha',
            'b 3|Beta',
        ]);
        expect(tiles.every((t) => t.kind === 'list')).toBe(true);
    });

    it('alternates movies and series even when the first titles are all movies', () => {
        const series = (name: string, count: number) =>
            served(name, count).map((m) => ({ ...m, mediaType: 'series' as const }));
        const tiles = mixCards([
            q('a', 'Alpha', [...served('a', 3), ...series('as', 3)]),
            q('b', 'Beta', [...served('b', 3), ...series('bs', 3)]),
        ])!;
        expect(tiles).toHaveLength(ROW_MAX_TILES);
        expect(tiles.map((t) => t.movie.mediaType)).toEqual(
            Array.from({ length: ROW_MAX_TILES }, (_, i) => (i % 2 ? 'series' : 'movie')),
        );
        expect(tiles.slice(0, 4).map((t) => `${t.movie.title}|${t.source}`)).toEqual([
            'a 1|Alpha',
            'as 1|Alpha',
            'b 1|Beta',
            'bs 1|Beta',
        ]);
    });

    it('caps at 10 and needs two services', () => {
        const many = mixCards([q('a', 'A', served('a', 10)), q('b', 'B', served('b', 10))])!;
        expect(many).toHaveLength(ROW_MAX_TILES);
        expect(mixCards([q('a', 'A', served('a', 10))])).toBeNull();
    });

    it('keeps the request state of a card (the line adds the badge)', () => {
        const req = card(5, { isAvailable: false, canRequest: true, actionType: 'request' });
        const tiles = mixCards([
            q('a', 'A', [req, ...served('a', 2)]),
            q('b', 'B', served('b', 3)),
        ])!;
        expect(tiles[0].movie.actionType).toBe('request');
        expect(tiles[0].source).toBe('A');
    });
});

describe('alternateKinds', () => {
    const tile = (title: string, mediaType: 'movie' | 'series') => ({
        kind: 'list' as const,
        movie: card(0, { title, mediaType }),
    });

    it('starts with the kind of the first tile and appends the rest of the longer kind', () => {
        const out = alternateKinds([
            tile('S1', 'series'),
            tile('S2', 'series'),
            tile('S3', 'series'),
            tile('M1', 'movie'),
        ]);
        expect(out.map((t) => (t.kind === 'list' ? t.movie.title : ''))).toEqual([
            'S1',
            'M1',
            'S2',
            'S3',
        ]);
        expect(alternateKinds([])).toEqual([]);
    });
});

describe('loadChoiceTiles (the endpoint)', () => {
    const base = { sql, user, accessCtx, seed: 12345, day: '2026-12-19' };

    it('loads one service with the same access arguments and no exclusions', async () => {
        loadCards.mockResolvedValue(served('x', 10));
        const out = await loadChoiceTiles(base, 'harbour');
        expect(out).not.toBe('unknown');
        if (out === 'unknown') return;
        expect(out.name).toBe('Harbour Plus');
        expect(out.tiles).toHaveLength(10);
        const [s, u, a, group, opts] = loadCards.mock.calls[0];
        expect(s).toBe(sql);
        expect(u).toBe(user);
        expect(a).toBe(accessCtx);
        expect(group.id).toBe('harbour');
        expect(opts).toEqual({ limit: ROW_MAX_TILES });
    });

    it('answers unknown for an id that is no group, without reading cards', async () => {
        await expect(loadChoiceTiles(base, 'nope')).resolves.toBe('unknown');
        expect(loadCards).not.toHaveBeenCalled();
    });

    it('builds the blend from the qualifying services', async () => {
        loadCards.mockImplementation(async (_s, _u, _a, group: { id: string }) =>
            served(group.id, 4),
        );
        const out = await loadChoiceTiles(base, MIXED_ID);
        expect(out).not.toBe('unknown');
        if (out === 'unknown') return;
        expect(out.tiles).toHaveLength(10);
        expect(new Set(out.tiles.map((t) => t.source)).size).toBeGreaterThan(1);
        expect(loadCards.mock.calls.every((c) => c[4].exclude.size === 0)).toBe(true);
    });

    it('answers an empty blend when fewer than two services qualify', async () => {
        loadCards.mockImplementation(async (_s, _u, _a, group: { id: string }) =>
            group.id === 'quiet' ? served('q', 4) : [],
        );
        const out = await loadChoiceTiles(base, MIXED_ID);
        expect(out).toEqual({ name: 'Mixed', tiles: [] });
    });
});

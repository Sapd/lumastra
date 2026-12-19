// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Invented list ids, names and titles only. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type postgres from 'postgres';
import type { SearchAccessContext } from '$lib/server/utils/search-access-context.js';

const state = { requestUrl: 'https://requests.example' };
const listItems = vi.fn();
const cachedLists = vi.fn();
const byTmdb = vi.fn();
const byInternal = vi.fn();
const accessible = vi.fn();
const watchedItems = vi.fn();

vi.mock('$lib/server/config', () => ({
    config: {
        get PUBLIC_REQUESTURL() {
            return state.requestUrl;
        },
    },
}));
vi.mock('$lib/server/utils/logger', () => ({
    Logger: { for: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) },
}));
vi.mock('$lib/server/utils/provider-config.js', () => ({
    getPrimaryExternalIdProvider: () => 'tmdb',
}));
vi.mock('$lib/server/ai/list-sync.js', () => ({
    CURATED_LISTS: [
        { list_id: 'harbour-movies', name: '🔴 Harbour Plus Movies' },
        { list_id: 'harbour-shows', name: '🔴 Harbour Plus Shows' },
        { list_id: 'rising', name: '🔥 Rising Now' },
        { list_id: 'lantern-movies', name: '🟣 Lantern Movies' },
        { list_id: 'lantern-shows', name: '🟣 Lantern Shows' },
        { list_id: 'lantern-all', name: '🟣 Lantern All' },
    ],
    getCachedLists: (...a: unknown[]) => cachedLists(...a),
    getCachedListItems: (...a: unknown[]) => listItems(...a),
}));
vi.mock('$lib/server/database/queries/for-you-helpers.queries.js', () => ({
    lookupAvailabilityByTmdbIds: (...a: unknown[]) => byTmdb(...a),
    lookupAvailabilityByInternalIds: (...a: unknown[]) => byInternal(...a),
}));
vi.mock('$lib/server/utils/media-access-batch.js', () => ({
    filterAccessibleMediaIds: (...a: unknown[]) => accessible(...a),
    restrictedAccess: (x: unknown) => ({ restricted: x }),
    unrestrictedAccess: () => ({ unrestricted: true }),
}));
vi.mock('$lib/server/database/queries/user-watch-history.queries.js', () => ({
    getWatchedItems: { all: (...a: unknown[]) => watchedItems(...a) },
}));

import { assistantTestUser } from './assistant-tools/test-context.js';
import {
    curatedCardKey,
    listCuratedLists,
    loadCuratedListCards,
    resolveCuratedGroup,
    watchOverlap,
} from './curated-list-cards.js';

const sql = {} as postgres.Sql;
const load = async (
    u: Parameters<typeof loadCuratedListCards>[1],
    a: SearchAccessContext,
    ref: string,
    opts?: Parameters<typeof loadCuratedListCards>[4],
) => {
    const group = await resolveCuratedGroup(ref);
    return group ? loadCuratedListCards(sql, u, a, group, opts) : [];
};
const access: SearchAccessContext = {
    username: 'alice',
    deniedGroupIds: null,
    ageRating: null,
    liveTvAllowed: true,
    showUnavailableMedia: true,
};
const user = assistantTestUser({ hasRequestPermission: true });

const item = (list: string, n: number, type: 'movie' | 'tv', rank = n) => ({
    list_id: list,
    rank,
    internal_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    primary_ext_id: String(n),
    imdb_id: null,
    media_type: type,
    title: `${type === 'movie' ? 'Film' : 'Series'} ${n}`,
    release_year: 2025,
    score: 70,
    poster_path: null,
    overview: null,
});

/** Library state: `have` = in library, `ask` = requestable, others unknown to the user. */
function setAvailability(have: number[], ask: number[], type: (n: number) => 'movie' | 'tv') {
    byTmdb.mockImplementation(async (_sql: unknown, ids: string[]) => {
        const map = new Map<string, Record<string, unknown>>();
        for (const id of ids) {
            const n = Number(id);
            if (!have.includes(n) && !ask.includes(n)) continue;
            map.set(`${id}:${type(n)}`, {
                primary_ext_id: id,
                media_type: type(n),
                internal_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
                is_available: have.includes(n),
                can_request: ask.includes(n),
            });
        }
        return map;
    });
}

const typeOf = (n: number): 'movie' | 'tv' => (n % 2 === 1 ? 'movie' : 'tv');

beforeEach(() => {
    vi.clearAllMocks();
    state.requestUrl = 'https://requests.example';
    cachedLists.mockResolvedValue([
        { list_id: 'harbour-movies', item_count: 3 },
        { list_id: 'harbour-shows', item_count: 2 },
        { list_id: 'rising', item_count: 0 },
    ]);
    listItems.mockImplementation(async (id: string) =>
        id === 'harbour-movies'
            ? [item(id, 1, 'movie'), item(id, 3, 'movie'), item(id, 5, 'movie')]
            : id === 'harbour-shows'
              ? [item(id, 2, 'tv'), item(id, 4, 'tv')]
              : [],
    );
    setAvailability([1, 2, 3, 4, 5], [], typeOf);
    accessible.mockImplementation(async (_s: unknown, ids: string[]) => new Set(ids));
    watchedItems.mockResolvedValue([]);
});

describe('listCuratedLists', () => {
    it('lists the groups with a clean name and the summed item count', async () => {
        await expect(listCuratedLists()).resolves.toEqual([
            { id: 'harbour', name: 'Harbour Plus', itemCount: 5 },
            { id: 'rising', name: 'Rising Now', itemCount: 0 },
            { id: 'lantern', name: 'Lantern', itemCount: 0 },
        ]);
    });

    it('still lists the groups when the cache cannot be read', async () => {
        cachedLists.mockRejectedValue(new Error('db'));
        const lists = await listCuratedLists();
        expect(lists.map((l) => l.id)).toEqual(['harbour', 'rising', 'lantern']);
        expect(lists.every((l) => l.itemCount === 0)).toBe(true);
    });
});

describe('loadCuratedListCards', () => {
    it('mixes movies and series of the group, alternating, movie first', async () => {
        const cards = await load(user, access, 'harbour');
        expect(cards.map((c) => c.title)).toEqual([
            'Film 1',
            'Series 2',
            'Film 3',
            'Series 4',
            'Film 5',
        ]);
        expect(cards[0]).toMatchObject({
            isAvailable: true,
            canRequest: false,
            actionType: 'watch',
            mediaType: 'movie',
        });
        expect(cards[0].actionUrl).toMatch(/^\/watch\/00000000-/);
        expect(cards[1].mediaType).toBe('series');
    });

    it('takes the group by id, by label, by list id and by name', async () => {
        for (const ref of ['harbour', 'Harbour Plus', 'harbour-shows', '🔴 Harbour Plus Movies']) {
            const cards = await load(user, access, ref);
            expect(cards.length, ref).toBe(5);
        }
        await expect(load(user, access, 'nope')).resolves.toEqual([]);
    });

    it('puts library titles the user has not watched first, requestable ones after', async () => {
        setAvailability([1, 2, 4], [3, 5], typeOf);
        const cards = await load(user, access, 'harbour');
        expect(cards.map((c) => [c.title, c.isAvailable])).toEqual([
            ['Film 1', true],
            ['Series 2', true],
            ['Series 4', true],
            ['Film 3', false],
            ['Film 5', false],
        ]);
        const request = cards[3];
        expect(request).toMatchObject({
            canRequest: true,
            actionType: 'request',
            actionUrl: 'https://requests.example/movie/3',
        });
        expect(request.externalIds).toMatchObject({ tmdb: '3' });
    });

    it('leaves watched titles out, or puts them last when asked', async () => {
        watchedItems.mockResolvedValue([{ tmdb_id: '1', media_type: 'movie', internal_id: null }]);
        const plain = await load(user, access, 'harbour');
        expect(plain.map((c) => c.title)).not.toContain('Film 1');
        const withWatched = await load(user, access, 'harbour', {
            includeWatched: true,
        });
        expect(withWatched.at(-1)?.title).toBe('Film 1');
    });

    it('shows requestable titles only when the unavailable-media switch is on', async () => {
        setAvailability([1], [2, 3], typeOf);
        const off = await load(user, { ...access, showUnavailableMedia: false }, 'harbour');
        expect(off.map((c) => c.title)).toEqual(['Film 1']);
        const on = await load(user, access, 'harbour');
        expect(on.map((c) => c.title).sort()).toEqual(['Film 1', 'Film 3', 'Series 2']);
    });

    it('shows requestable titles only to a user who may request, and only with a request page', async () => {
        setAvailability([1], [2, 3], typeOf);
        const noPermission = await load(
            assistantTestUser({ hasRequestPermission: false }),
            access,
            'harbour',
        );
        expect(noPermission.map((c) => c.title)).toEqual(['Film 1']);
        state.requestUrl = '';
        const noPage = await load(user, access, 'harbour');
        expect(noPage.map((c) => c.title)).toEqual(['Film 1']);
    });

    it('skips a requestable title without a provider id, so no /movie/null link', async () => {
        listItems.mockImplementation(async (id: string) =>
            id === 'harbour-movies'
                ? [
                      item(id, 1, 'movie'),
                      { ...item(id, 3, 'movie'), primary_ext_id: null as unknown as string },
                  ]
                : [],
        );
        byTmdb.mockImplementation(async () => new Map());
        byInternal.mockImplementation(
            async (_s: unknown, ids: string[]) =>
                new Map(
                    ids.map((id) => [
                        id,
                        {
                            primary_ext_id: '',
                            media_type: 'movie',
                            internal_id: id,
                            is_available: false,
                            can_request: true,
                        },
                    ]),
                ),
        );
        const cards = await load(user, access, 'harbour');
        expect(cards.map((c) => c.actionUrl)).not.toContainEqual(expect.stringContaining('null'));
        expect(cards.every((c) => c.title !== 'Film 3')).toBe(true);
    });

    it('drops a requestable row the service says cannot be requested', async () => {
        byTmdb.mockImplementation(
            async () =>
                new Map([
                    [
                        '1:movie',
                        {
                            primary_ext_id: '1',
                            media_type: 'movie',
                            internal_id: '00000000-0000-4000-8000-000000000001',
                            is_available: false,
                            can_request: false,
                        },
                    ],
                ]),
        );
        await expect(load(user, access, 'harbour')).resolves.toEqual([]);
    });

    it('drops titles outside the access boundary and those the denied-group / age gate rejects', async () => {
        const gated: SearchAccessContext = {
            ...access,
            deniedGroupIds: ['g-1'],
            ageRating: { maxAgeRating: 12, allowUnrated: false },
        };
        accessible.mockImplementation(async (_s: unknown, ids: string[]) => new Set(ids.slice(1)));
        setAvailability([1, 2, 3], [], typeOf);
        const cards = await load(user, gated, 'harbour');
        expect(accessible).toHaveBeenCalledTimes(1);
        expect(accessible.mock.calls[0][2]).toEqual({
            restricted: { deniedGroupIds: ['g-1'], maxAgeRating: 12, allowUnrated: false },
        });
        // 4 and 5 are not in the user's library scope; the first accessible id (1) is rejected.
        expect(cards.map((c) => c.title).sort()).toEqual(['Film 3', 'Series 2']);
    });

    it('returns nothing when the gate cannot be checked', async () => {
        accessible.mockRejectedValue(new Error('db'));
        const cards = await load(user, { ...access, deniedGroupIds: ['g-1'] }, 'harbour');
        expect(cards).toEqual([]);
    });

    it('returns nothing for an age-restricted profile', async () => {
        const kid = assistantTestUser({ isAgeRestricted: true, maxAgeRating: 12 });
        await expect(load(kid, access, 'harbour')).resolves.toEqual([]);
        expect(listItems).not.toHaveBeenCalled();
    });

    it('honours the limit and the exclusions, and shows a title of two lists once', async () => {
        listItems.mockImplementation(async (id: string) =>
            id === 'harbour-movies'
                ? [item(id, 1, 'movie'), item(id, 3, 'movie')]
                : [item(id, 1, 'movie'), item(id, 2, 'tv')],
        );
        const all = await load(user, access, 'harbour');
        expect(all.map((c) => c.title)).toEqual(['Film 1', 'Series 2', 'Film 3']);
        const [first] = all;
        const cut = await load(user, access, 'harbour', {
            limit: 1,
            exclude: new Set([curatedCardKey(first)]),
        });
        // Movies lead the alternation: with Film 1 excluded, Film 3 is first.
        expect(cut.map((c) => c.title)).toEqual(['Film 3']);
    });

    it('resolves a row that has no numeric id through its internal id', async () => {
        listItems.mockImplementation(async (id: string) =>
            id === 'harbour-movies'
                ? [{ ...item(id, 1, 'movie'), primary_ext_id: 'tt-local' }]
                : [],
        );
        byInternal.mockImplementation(
            async () =>
                new Map([
                    [
                        '00000000-0000-4000-8000-000000000001',
                        {
                            primary_ext_id: '',
                            media_type: 'movie',
                            internal_id: '00000000-0000-4000-8000-000000000001',
                            is_available: true,
                            can_request: false,
                        },
                    ],
                ]),
        );
        const cards = await load(user, access, 'harbour');
        expect(cards.map((c) => c.title)).toEqual(['Film 1']);
    });

    it('reads every list of a stem, an -all list too, and shows a title once', async () => {
        // An "-all" id can hold shows only: its movies come from the movies list.
        listItems.mockImplementation(async (id: string) =>
            id === 'lantern-all'
                ? [item(id, 2, 'tv'), item(id, 1, 'movie')]
                : id === 'lantern-movies'
                  ? [item(id, 1, 'movie')]
                  : [],
        );
        const cards = await load(user, access, 'lantern');
        expect(cards.map((c) => c.title)).toEqual(['Film 1', 'Series 2']);
        expect(new Set(listItems.mock.calls.map((c) => c[0]))).toContain('lantern-movies');
    });
});

describe('watchOverlap', () => {
    it('counts the distinct watched titles of the lists', () => {
        const lists = new Map([
            ['a', [item('a', 1, 'movie'), item('a', 2, 'tv')]],
            ['b', [item('b', 1, 'movie'), item('b', 3, 'movie')]],
        ]);
        expect(watchOverlap(lists, new Set(['1:movie', '2:movie', '3:movie']))).toBe(2);
    });
});

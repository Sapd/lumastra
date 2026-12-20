// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Example titles are invented. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type postgres from 'postgres';

const state = {
    flag: true,
    assistant: true,
    aiChips: true,
    writes: true,
    health: 'ok' as 'ok' | 'down' | 'unknown',
};
const store = new Map<string, unknown>();
const cacheSet = vi.fn(async (key: string, value: unknown, _ttl?: number) => {
    store.set(key, value);
});
const buildHistoryChipsAndTiles = vi.fn();
const lastFinishedSeriesKey = vi.fn();
const getCachedAiChips = vi.fn();
const scheduleAiChips = vi.fn();
const getProviderHealth = vi.fn(() => state.health);
const buildAccess = vi.fn();
const getChatProvider = vi.fn();
const buildCuratedListRow = vi.fn();

vi.mock('$lib/server/config', () => ({
    config: {
        get FEATURE_HOME_ASSISTANT() {
            return state.flag;
        },
        get FEATURE_ASSISTANT_WRITES() {
            return state.writes;
        },
        get ASSISTANT_AI_CHIPS() {
            return state.aiChips;
        },
    },
    features: {
        get aiAssistant() {
            return state.assistant;
        },
    },
}));
vi.mock('$lib/server/config/domains/ai.js', () => ({
    getAiConfig: () => ({ assistantName: 'Lumi' }),
}));
vi.mock('$lib/server/cache', () => ({
    CACHE_NAMESPACES: { assistantHomeChips: {} },
    cacheManager: {
        for: () => ({
            get: async (key: string) => store.get(key) ?? null,
            set: (key: string, value: unknown, ttl: number) => cacheSet(key, value, ttl),
        }),
    },
}));
vi.mock('$lib/server/utils/search-access-context.js', () => ({
    buildSearchAccessContext: (...a: unknown[]) => buildAccess(...a),
    scopedCacheKey: (prefix: string, _ctx: unknown, extras: string[] = []) =>
        `${[prefix, ...extras].join(':')}|scope`,
}));
vi.mock('./assistant-health.js', () => ({ getProviderHealth: () => getProviderHealth() }));
vi.mock('./home-chips.service.js', async () => ({
    buildHistoryChipsAndTiles: (...a: unknown[]) => buildHistoryChipsAndTiles(...a),
    lastFinishedSeriesKey: (...a: unknown[]) => lastFinishedSeriesKey(...a),
    // A stand-in with the same order as the real mixer (tested on its own).
    mixChips: (
        history: Array<Record<string, unknown>>,
        ai: string[],
        opts: { liveTv: boolean; requests: boolean; listLabel?: string },
    ) => [
        ...history.slice(0, 2),
        ...(opts.listLabel
            ? [{ kind: 'history', template: 'list_new', title: opts.listLabel }]
            : []),
        ...ai.map((text) => ({ kind: 'ai', text })),
        ...(opts.liveTv ? [{ kind: 'fixed', key: 'tv_tonight' }] : []),
        { kind: 'fixed', key: 'what_to_watch' },
        { kind: 'fixed', key: 'surprise_me' },
        ...(opts.requests ? [{ kind: 'fixed', key: 'request_something' }] : []),
    ],
}));
vi.mock('./curated-list-row.js', () => ({
    buildCuratedListRow: (...a: unknown[]) => buildCuratedListRow(...a),
    curatedCardKey: (movie: { title: string }) => movie.title,
}));
vi.mock('./ai-chips.service.js', () => ({
    getCachedAiChips: (...a: unknown[]) => getCachedAiChips(...a),
    scheduleAiChips: (...a: unknown[]) => scheduleAiChips(...a),
}));
vi.mock('./assistant-provider/index.js', () => ({ getChatProvider: () => getChatProvider() }));
vi.mock('$lib/server/utils/logger', () => ({
    Logger: { for: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) },
}));

import { assistantTestUser } from './assistant-tools/test-context.js';
import { loadHomeAssistant, withoutHeroTile } from './home-assistant.service.js';

const sql = {} as postgres.Sql;
const user = assistantTestUser({ hasRequestPermission: true });
// The user may request, so the key carries `req`.
const KEY = `v2:history-chips:${user.userId}:en:req|scope`;
const KEY_DE = `v2:history-chips:${user.userId}:de:req|scope`;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    vi.clearAllMocks();
    store.clear();
    Object.assign(state, {
        flag: true,
        assistant: true,
        aiChips: true,
        writes: true,
        health: 'ok',
    });
    buildAccess.mockResolvedValue({ liveTvAllowed: true });
    buildHistoryChipsAndTiles.mockResolvedValue({
        chips: [{ kind: 'history', template: 'continue', title: 'The Long Harbour' }],
        tiles: [],
    });
    lastFinishedSeriesKey.mockResolvedValue('series-1');
    buildCuratedListRow.mockResolvedValue(null);
    getCachedAiChips.mockResolvedValue([]);
});

describe('loadHomeAssistant: who gets which box', () => {
    const SEARCH_ONLY = { mode: 'search', chatbotName: '', chips: [] };

    /** Nothing that costs a query or a model call ran. */
    function expectNothingBuilt(): void {
        expect(buildAccess).not.toHaveBeenCalled();
        expect(buildHistoryChipsAndTiles).not.toHaveBeenCalled();
        expect(buildCuratedListRow).not.toHaveBeenCalled();
        expect(getCachedAiChips).not.toHaveBeenCalled();
        expect(scheduleAiChips).not.toHaveBeenCalled();
        expect(cacheSet).not.toHaveBeenCalled();
    }

    it('is search only by flag', async () => {
        state.flag = false;
        await expect(loadHomeAssistant({ user, sql })).resolves.toEqual(SEARCH_ONLY);
        // Nothing is probed or read for a deployment that has the assistant off.
        expect(getProviderHealth).not.toHaveBeenCalled();
        expectNothingBuilt();
    });

    it('is search only when the assistant itself is not configured', async () => {
        state.assistant = false;
        await expect(loadHomeAssistant({ user, sql })).resolves.toEqual(SEARCH_ONLY);
        expect(getProviderHealth).not.toHaveBeenCalled();
        expectNothingBuilt();
    });

    it('is absent without a signed-in user or a database', async () => {
        await expect(loadHomeAssistant({ user: null, sql })).resolves.toBeNull();
        await expect(loadHomeAssistant({ user, sql: null })).resolves.toBeNull();
        state.flag = false;
        await expect(loadHomeAssistant({ user: null, sql })).resolves.toBeNull();
    });

    it('is search only for an age-restricted profile, before anything about them is read', async () => {
        const kid = assistantTestUser({ isAgeRestricted: true, maxAgeRating: 12 });
        await expect(loadHomeAssistant({ user: kid, sql })).resolves.toEqual(SEARCH_ONLY);
        expect(getProviderHealth).not.toHaveBeenCalled();
        expectNothingBuilt();
    });

    it.each(['down', 'unknown'] as const)(
        'is search only while the provider is %s',
        async (health) => {
            state.health = health;
            await expect(loadHomeAssistant({ user, sql })).resolves.toEqual(SEARCH_ONLY);
            expectNothingBuilt();
        },
    );

    it('is search only, not an error, when something throws', async () => {
        buildAccess.mockRejectedValue(new Error('db down'));
        await expect(loadHomeAssistant({ user, sql })).resolves.toEqual(SEARCH_ONLY);
    });

    it('is the full box when everything is on', async () => {
        const data = await loadHomeAssistant({ user, sql });
        expect(data?.mode).toBe('full');
        expect(data?.chatbotName).toBe('Lumi');
    });
});

describe('loadHomeAssistant: chips', () => {
    it('renders fixed chips at once on a cold cache and rebuilds history chips in the background', async () => {
        let release!: (built: unknown) => void;
        buildHistoryChipsAndTiles.mockReturnValue(new Promise((resolve) => (release = resolve)));

        const first = await loadHomeAssistant({ user, sql });
        // The load returned while the history queries are still running.
        expect(first).toEqual({
            mode: 'full',
            chatbotName: 'Lumi',
            // Compact context (the setting's default): six earlier turns.
            historyTurns: 6,
            persona: { seed: expect.any(Number) },
            tiles: [],
            listRow: null,
            chips: [
                { kind: 'fixed', key: 'tv_tonight' },
                { kind: 'fixed', key: 'what_to_watch' },
                { kind: 'fixed', key: 'surprise_me' },
                { kind: 'fixed', key: 'request_something' },
            ],
        });
        expect(scheduleAiChips).not.toHaveBeenCalled();

        const tile = {
            kind: 'pick',
            movie: { title: 'Quillon Harbour', externalIds: { internal: 'm-1' } },
        };
        release({
            chips: [{ kind: 'history', template: 'continue', title: 'The Long Harbour' }],
            tiles: [tile],
        });
        await flush();
        expect(cacheSet).toHaveBeenCalledWith(
            KEY,
            {
                chips: [{ kind: 'history', template: 'continue', title: 'The Long Harbour' }],
                tiles: [tile],
                listRow: null,
                fingerprint: 'series-1',
            },
            900_000,
        );

        const second = await loadHomeAssistant({ user, sql });
        expect(second!.chips[0]).toEqual({
            kind: 'history',
            template: 'continue',
            title: 'The Long Harbour',
        });
        // The tiles of the cached entry travel with the chips.
        expect(second!.tiles).toEqual([tile]);
    });

    it('rebuilds an entry written before the poster tiles existed', async () => {
        store.set(KEY, {
            chips: [{ kind: 'history', template: 'continue', title: 'The Long Harbour' }],
            fingerprint: 'series-1',
        });
        const data = await loadHomeAssistant({ user, sql });
        // The old entry still serves this render, and a rebuild starts.
        expect(data!.chips[0]).toMatchObject({ title: 'The Long Harbour' });
        expect(data!.tiles).toEqual([]);
        expect(buildHistoryChipsAndTiles).toHaveBeenCalledTimes(1);
    });

    it('rebuilds an entry written before the curated list row existed', async () => {
        store.set(KEY, { chips: [], tiles: [], fingerprint: 'series-1' });
        const data = await loadHomeAssistant({ user, sql });
        expect(data!.listRow).toBeNull();
        expect(buildHistoryChipsAndTiles).toHaveBeenCalledTimes(1);
    });

    it('caches the list row built with the top row excluded, and serves it with its chip', async () => {
        const tile = {
            kind: 'pick',
            movie: { title: 'Quillon Harbour', externalIds: { internal: 'm-1' } },
        };
        const row = {
            id: 'harbour-plus',
            name: 'Harbour Plus',
            tiles: [{ kind: 'list', movie: { title: 'Glass Orchard' } }],
        };
        buildHistoryChipsAndTiles.mockResolvedValue({ chips: [], tiles: [tile] });
        buildCuratedListRow.mockResolvedValue(row);
        await loadHomeAssistant({ user, sql });
        await flush();
        const args = buildCuratedListRow.mock.calls[0][0] as { exclude: Set<string>; day: string };
        expect([...args.exclude]).toEqual(['Quillon Harbour']);
        expect(args.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        const data = await loadHomeAssistant({ user, sql });
        expect(data!.listRow).toEqual(row);
        expect(data!.chips).toContainEqual({
            kind: 'history',
            template: 'list_new',
            title: 'Harbour Plus',
        });
    });

    it('rebuilds a cached row that has no pills yet, keeps one that has them', async () => {
        const row = { id: 'harbour-plus', name: 'Harbour Plus', tiles: [] };
        store.set(KEY, { chips: [], tiles: [], listRow: row, fingerprint: 'series-1' });
        await loadHomeAssistant({ user, sql });
        expect(buildHistoryChipsAndTiles).toHaveBeenCalledTimes(1);
        await flush();
        store.set(KEY, {
            chips: [],
            tiles: [],
            listRow: { ...row, choices: [{ id: 'harbour-plus', name: 'Harbour Plus' }] },
            fingerprint: 'series-1',
        });
        buildHistoryChipsAndTiles.mockClear();
        await loadHomeAssistant({ user, sql });
        expect(buildHistoryChipsAndTiles).not.toHaveBeenCalled();
    });

    it('keeps entries of a user with and without request permission apart', async () => {
        const without = assistantTestUser({ hasRequestPermission: false });
        buildHistoryChipsAndTiles.mockResolvedValue({ chips: [], tiles: [] });
        await loadHomeAssistant({ user: without, sql });
        await flush();
        expect(cacheSet.mock.calls.map((c) => c[0])).toEqual([
            `v2:history-chips:${without.userId}:en|scope`,
        ]);
        // The entry the other user wrote is not served to the one with the permission.
        await loadHomeAssistant({ user, sql });
        expect(buildHistoryChipsAndTiles).toHaveBeenCalledTimes(2);
    });

    it('does not rebuild an entry that has its tiles', async () => {
        store.set(KEY, { chips: [], tiles: [], listRow: null, fingerprint: 'series-1' });
        await loadHomeAssistant({ user, sql });
        expect(buildHistoryChipsAndTiles).not.toHaveBeenCalled();
    });

    it('hands the client a stable per-user seed and keeps the time of day out of the cache', async () => {
        const a = await loadHomeAssistant({ user, sql });
        const b = await loadHomeAssistant({ user, sql });
        expect(a!.persona).toEqual(b!.persona);
        const other = await loadHomeAssistant({
            user: { ...user, userId: 'other-user' as never },
            sql,
        });
        expect(other!.persona!.seed).not.toBe(a!.persona!.seed);
        // The cached part is the chips and a fingerprint, nothing time-based.
        for (const call of cacheSet.mock.calls) {
            expect(Object.keys(call[1] as object).sort()).toEqual([
                'chips',
                'fingerprint',
                'listRow',
                'tiles',
            ]);
        }
    });

    it('starts one rebuild when several loads hit the cold cache together', async () => {
        buildHistoryChipsAndTiles.mockReturnValue(new Promise(() => undefined));
        await Promise.all([loadHomeAssistant({ user, sql }), loadHomeAssistant({ user, sql })]);
        expect(buildHistoryChipsAndTiles).toHaveBeenCalledTimes(1);
    });

    it('puts cached AI chips after the history chips and schedules a refresh without waiting', async () => {
        store.set(KEY_DE, {
            chips: [{ kind: 'history', template: 'similar', title: 'Glass Orchard' }],
            tiles: [],
            listRow: null,
            fingerprint: 'series-7',
        });
        getCachedAiChips.mockResolvedValue(['A short film tonight']);
        const data = await loadHomeAssistant({ user, sql, locale: 'de' });
        expect(data!.chips.slice(0, 2)).toEqual([
            { kind: 'history', template: 'similar', title: 'Glass Orchard' },
            { kind: 'ai', text: 'A short film tonight' },
        ]);
        expect(scheduleAiChips).toHaveBeenCalledWith(
            expect.objectContaining({ userId: user.userId, fingerprint: 'series-7', locale: 'de' }),
        );
        expect(buildHistoryChipsAndTiles).not.toHaveBeenCalled();
        // The cached set is locale free; it is written in the request locale on the way out.
        expect(getCachedAiChips).toHaveBeenCalledWith(user.userId, expect.anything(), 'de');
    });

    it('neither reads nor schedules AI chips unless ASSISTANT_AI_CHIPS is on', async () => {
        state.aiChips = false;
        store.set(KEY, {
            chips: [{ kind: 'history', template: 'similar', title: 'Glass Orchard' }],
            tiles: [],
            listRow: null,
            fingerprint: 'series-7',
        });
        getCachedAiChips.mockResolvedValue(['A short film tonight']);
        const data = await loadHomeAssistant({ user, sql });
        expect(getCachedAiChips).not.toHaveBeenCalled();
        expect(scheduleAiChips).not.toHaveBeenCalled();
        expect(data!.chips).not.toContainEqual({ kind: 'ai', text: 'A short film tonight' });
        // The history and fixed chips are still there.
        expect(data!.chips[0]).toMatchObject({ kind: 'history' });
    });

    it('offers "request something" only to a user who can confirm a request', async () => {
        const noRequests = assistantTestUser();
        const a = await loadHomeAssistant({ user: noRequests, sql });
        expect(a!.chips).not.toContainEqual({ kind: 'fixed', key: 'request_something' });
        state.writes = false;
        const b = await loadHomeAssistant({ user, sql });
        expect(b!.chips).not.toContainEqual({ kind: 'fixed', key: 'request_something' });
    });

    it('leaves out the Live TV chip without Live TV access', async () => {
        buildAccess.mockResolvedValue({ liveTvAllowed: false });
        const data = await loadHomeAssistant({ user, sql });
        expect(data!.chips).not.toContainEqual({ kind: 'fixed', key: 'tv_tonight' });
    });

    it('still shows the box with fixed chips when the history queries fail', async () => {
        buildHistoryChipsAndTiles.mockRejectedValue(new Error('db down'));
        const data = await loadHomeAssistant({ user, sql });
        await flush();
        expect(data!.chips.length).toBeGreaterThan(0);
        expect(cacheSet).not.toHaveBeenCalled();
    });

    it('never calls the model', async () => {
        await loadHomeAssistant({ user, sql });
        await flush();
        expect(getChatProvider).not.toHaveBeenCalled();
    });
});

describe('withoutHeroTile', () => {
    const tile = (id: string, title: string) => ({
        kind: 'continue' as const,
        movie: { title, externalIds: { internal: id } } as never,
    });
    const data = {
        chatbotName: 'Lumi',
        chips: [],
        tiles: [tile('s-1', 'The Long Harbour'), tile('s-2', 'Quillon Harbour')],
    };

    it('drops the tile of the series the hero leads with', () => {
        expect(withoutHeroTile(data, 's-1')!.tiles!.map((t) => t.movie.title)).toEqual([
            'Quillon Harbour',
        ]);
    });

    it('changes nothing without a hero lead, without tiles or without a box', () => {
        expect(withoutHeroTile(data, null)).toBe(data);
        expect(withoutHeroTile({ ...data, tiles: [] }, 's-1')!.tiles).toEqual([]);
        expect(withoutHeroTile(null, 's-1')).toBeNull();
    });
});

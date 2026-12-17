// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * getDossierText: what is cached, what is not, and that concurrent misses share
 * one build. The fact loader and the cache are scripted.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
const sets: Array<{ key: string; userId?: string }> = [];
vi.mock('$lib/server/cache/index.js', () => ({
    CACHE_NAMESPACES: { assistantDossier: { name: 'assistant-dossier' } },
    cacheManager: {
        for: () => ({
            get: async (key: string) => store.get(key) ?? null,
            set: async (key: string, value: unknown, _ttl?: number, userId?: string) => {
                store.set(key, value);
                sets.push({ key, userId });
            },
            deleteUserCache: async (userId: string) => {
                deleted.push(userId);
            },
        }),
    },
}));
const deleted: string[] = [];
const settingsReads = { count: 0 };
const settingsState = {
    value: {
        disabled: false,
        hiddenSections: [] as string[],
        hiddenItems: [] as string[],
        narrative: null as string | null,
        narrativeBuiltAt: null as Date | null,
        version: 0,
    },
    fail: false,
};
vi.mock('$lib/server/database/queries/assistant-dossier.queries.js', () => ({
    getDossierSettings: async () => {
        settingsReads.count++;
        if (settingsState.fail) throw new Error('db down');
        return settingsState.value;
    },
}));
const maybeScheduleNarrative = vi.fn();
vi.mock('./narrative-service.js', () => ({
    maybeScheduleNarrative: async (...a: unknown[]) => maybeScheduleNarrative(...a),
}));
const computeDossierFacts = vi.fn();
vi.mock('./facts.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./facts.js')>()),
    computeDossierFacts: (...a: unknown[]) => computeDossierFacts(...a),
    loadRecentPlays: async () => [
        { id: 'series-1', kind: 'series', title: 'Today Harbour', episode: 'S1E2' },
        { id: 'movie-1', kind: 'movie', title: 'Tonight Film', episode: null },
    ],
}));

const {
    getDossierText,
    getRecentPlaysBlock,
    getDossierView,
    invalidateDossierCache,
    readDossierSettings,
} = await import('./index.js');
const { emptyDossierFacts } = await import('./facts.js');
const { heavyFacts, id } = await import('./dossier.test-support.js');

const base = {
    sql: {} as never,
    userId: '11111111-1111-4111-8111-111111111111' as never,
    accessCtx: {
        username: 'alice',
        deniedGroupIds: null,
        ageRating: null,
        liveTvAllowed: true,
        showUnavailableMedia: true,
    },
    size: 'compact' as const,
    sharedSurface: false,
};

beforeEach(() => {
    store.clear();
    sets.length = 0;
    computeDossierFacts.mockReset();
    maybeScheduleNarrative.mockReset();
    deleted.length = 0;
    settingsReads.count = 0;
    settingsState.fail = false;
    settingsState.value = {
        disabled: false,
        hiddenSections: [],
        hiddenItems: [],
        narrative: null,
        narrativeBuiltAt: null,
        version: 0,
    };
});

describe('getDossierText', () => {
    it('caches a complete build under the user id and serves it without a rebuild', async () => {
        computeDossierFacts.mockResolvedValue(emptyDossierFacts('compact'));
        const first = await getDossierText(base);
        const second = await getDossierText(base);
        expect(second).toEqual(first);
        expect(computeDossierFacts).toHaveBeenCalledTimes(1);
        expect(sets).toHaveLength(1);
        expect(sets[0].userId).toBe(base.userId);
    });

    it('does not cache a build in which a section failed, and never calls it a cold start', async () => {
        const facts = emptyDossierFacts('compact');
        facts.failedSections = ['likes'];
        computeDossierFacts.mockResolvedValue(facts);
        const first = await getDossierText(base);
        expect(first?.text).not.toContain('COLD START');
        expect(sets).toHaveLength(0);
        // The next question rebuilds, and a healthy build is cached.
        computeDossierFacts.mockResolvedValue(emptyDossierFacts('compact'));
        await getDossierText(base);
        expect(computeDossierFacts).toHaveBeenCalledTimes(2);
        expect(sets).toHaveLength(1);
    });

    it('lets concurrent misses share one build', async () => {
        let release: (v: unknown) => void = () => undefined;
        computeDossierFacts.mockReturnValue(
            new Promise((resolve) => {
                release = resolve;
            }),
        );
        const a = getDossierText(base);
        const b = getDossierText(base);
        const c = getDossierText(base);
        await vi.waitFor(() => expect(computeDossierFacts).toHaveBeenCalled());
        release(emptyDossierFacts('compact'));
        const results = await Promise.all([a, b, c]);
        expect(computeDossierFacts).toHaveBeenCalledTimes(1);
        expect(results[1]).toEqual(results[0]);
        expect(results[2]).toEqual(results[0]);
    });

    it('returns null when the build throws, and the next call tries again', async () => {
        computeDossierFacts.mockRejectedValueOnce(new Error('db down'));
        expect(await getDossierText(base)).toBeNull();
        computeDossierFacts.mockResolvedValue(emptyDossierFacts('compact'));
        expect(await getDossierText(base)).not.toBeNull();
    });

    it('builds nothing for a shared surface', async () => {
        expect(await getDossierText({ ...base, sharedSurface: true })).toBeNull();
        expect(computeDossierFacts).not.toHaveBeenCalled();
    });
});

describe('getRecentPlaysBlock', () => {
    it('is cached per user so a burst of questions reads the database once', async () => {
        const a = await getRecentPlaysBlock(base);
        expect(a).toContain('"Today Harbour"');
        expect(sets).toHaveLength(1);
        const b = await getRecentPlaysBlock(base);
        expect(b).toBe(a);
        expect(sets).toHaveLength(1);
    });
});

describe('settings passed in by the caller', () => {
    it('are used by both calls without another read', async () => {
        computeDossierFacts.mockResolvedValue(emptyDossierFacts('compact'));
        const settings = await readDossierSettings(base.sql, base.userId);
        expect(settingsReads.count).toBe(1);
        await getDossierText({ ...base, settings });
        await getRecentPlaysBlock({ ...base, settings });
        expect(settingsReads.count).toBe(1);
    });

    it('null (unreadable) means off for both calls', async () => {
        expect(await getDossierText({ ...base, settings: null })).toMatchObject({
            disabled: true,
        });
        expect(await getRecentPlaysBlock({ ...base, settings: null })).toBe('');
        expect(settingsReads.count).toBe(0);
    });

    it('readDossierSettings gives null when the read fails', async () => {
        settingsState.fail = true;
        expect(await readDossierSettings(base.sql, base.userId)).toBeNull();
    });
});

describe('the knowledge settings of the user', () => {
    it('gives nothing, and builds nothing, while the user has switched it off', async () => {
        settingsState.value = { ...settingsState.value, disabled: true, version: 5 };
        const result = await getDossierText(base);
        expect(result).toEqual({ text: '', ratings: 0, disabled: true });
        expect(computeDossierFacts).not.toHaveBeenCalled();
        expect(sets).toHaveLength(0);
    });

    it('treats an unreadable switch as off, never as show-everything', async () => {
        settingsState.fail = true;
        const result = await getDossierText(base);
        expect(result?.disabled).toBe(true);
        expect(computeDossierFacts).not.toHaveBeenCalled();
    });

    it('drops a deleted line and a deleted section from the text the model receives', async () => {
        computeDossierFacts.mockResolvedValue(heavyFacts('large'));
        const all = await getDossierText({ ...base, size: 'large' });
        expect(all?.text).toContain('Liked Harbour Number 0');
        expect(all?.text).toContain('MUSIC:');

        settingsState.value = {
            disabled: false,
            hiddenSections: ['music'],
            hiddenItems: [`likes:${id(0)}`],
            narrative: null,
            narrativeBuiltAt: null,
            version: 7,
        };
        const filtered = await getDossierText({ ...base, size: 'large' });
        expect(filtered?.text).not.toContain('Liked Harbour Number 0');
        expect(filtered?.text).toContain('Liked Harbour Number 1');
        expect(filtered?.text).not.toContain('MUSIC:');
    });

    it('serves a change at once: the settings version is part of the cache key', async () => {
        computeDossierFacts.mockResolvedValue(heavyFacts('large'));
        const first = await getDossierText({ ...base, size: 'large' });
        // Same settings: cache hit, no rebuild.
        await getDossierText({ ...base, size: 'large' });
        expect(computeDossierFacts).toHaveBeenCalledTimes(1);

        settingsState.value = {
            disabled: false,
            hiddenSections: [],
            hiddenItems: [`likes:${id(0)}`],
            narrative: null,
            narrativeBuiltAt: null,
            version: 9,
        };
        const second = await getDossierText({ ...base, size: 'large' });
        expect(computeDossierFacts).toHaveBeenCalledTimes(2);
        expect(second?.text).not.toBe(first?.text);
        expect(new Set(sets.map((s) => s.key)).size).toBe(2);
    });

    it('drops the cached dossier of the user on invalidation', async () => {
        await invalidateDossierCache(base.userId);
        expect(deleted).toEqual([base.userId]);
    });
});

describe('getDossierView', () => {
    it('lists what the model reads per section and line, with the deletions applied', async () => {
        computeDossierFacts.mockResolvedValue(heavyFacts('compact'));
        settingsState.value = {
            disabled: false,
            hiddenSections: ['music'],
            hiddenItems: [`likes:${id(0)}`],
            narrative: null,
            narrativeBuiltAt: null,
            version: 3,
        };
        const view = await getDossierView({
            sql: base.sql,
            userId: base.userId,
            accessCtx: base.accessCtx,
            size: 'compact',
        });
        expect(view).not.toBeNull();
        const keys = view!.sections.map((s) => s.key);
        expect(keys).toContain('likes');
        expect(keys).not.toContain('music');
        const likes = view!.sections.find((s) => s.key === 'likes')!;
        expect(likes.lines.length).toBeGreaterThan(0);
        expect(likes.lines.map((l) => l.key)).not.toContain(`likes:${id(0)}`);
        expect(likes.lines.every((l) => likes.text.includes(l.text))).toBe(true);
        expect(view!.sources).toContain('watch_history');
    });

    it('is null when the facts cannot be built', async () => {
        computeDossierFacts.mockRejectedValue(new Error('db down'));
        expect(
            await getDossierView({
                sql: base.sql,
                userId: base.userId,
                accessCtx: base.accessCtx,
                size: 'compact',
            }),
        ).toBeNull();
    });
});

describe('RECENT and the fallback honour the deletions', () => {
    it('drops a hidden series and a hidden movie from RECENT, and caches per settings version', async () => {
        const all = await getRecentPlaysBlock(base);
        expect(all).toContain('"Today Harbour" S1E2');
        expect(all).toContain('"Tonight Film"');

        settingsState.value = {
            disabled: false,
            hiddenSections: [],
            hiddenItems: ['open_series:series-1'],
            narrative: null,
            narrativeBuiltAt: null,
            version: 4,
        };
        const filtered = await getRecentPlaysBlock(base);
        expect(filtered).not.toContain('Today Harbour');
        expect(filtered).toContain('"Tonight Film"');

        settingsState.value = {
            ...settingsState.value,
            hiddenItems: [],
            hiddenSections: ['movies'],
            version: 5,
        };
        const bySection = await getRecentPlaysBlock(base);
        expect(bySection).toContain('Today Harbour');
        expect(bySection).not.toContain('Tonight Film');
    });

    it('gives no RECENT line while the knowledge is off', async () => {
        settingsState.value = { ...settingsState.value, disabled: true, version: 6 };
        expect(await getRecentPlaysBlock(base)).toBe('');
    });

    it('treats a failed build as unavailable, not as a null fallback, once something is deleted', async () => {
        computeDossierFacts.mockRejectedValue(new Error('db down'));
        settingsState.value = {
            disabled: false,
            hiddenSections: [],
            hiddenItems: ['likes:x'],
            narrative: null,
            narrativeBuiltAt: null,
            version: 2,
        };
        expect((await getDossierText(base))?.disabled).toBe(true);
        settingsState.value = {
            disabled: false,
            hiddenSections: ['music'],
            hiddenItems: [],
            narrative: null,
            narrativeBuiltAt: null,
            version: 3,
        };
        expect((await getDossierText(base))?.disabled).toBe(true);
        settingsState.value = {
            disabled: false,
            hiddenSections: [],
            hiddenItems: [],
            narrative: null,
            narrativeBuiltAt: null,
            version: 0,
        };
        expect(await getDossierText(base)).toBeNull();
    });
});

describe('the taste narrative', () => {
    const NOTE = 'This viewer seems to like calm dramas.';

    it('is the first section of the large text and absent from compact', async () => {
        settingsState.value = { ...settingsState.value, narrative: NOTE, version: 3 };
        computeDossierFacts.mockResolvedValue(heavyFacts('large'));
        const large = await getDossierText({ ...base, size: 'large' });
        expect(large?.text.split('\n')[1]).toBe(
            `PROFILE NOTE (a guess from viewing data, may be wrong): ${NOTE}`,
        );
        computeDossierFacts.mockResolvedValue(heavyFacts('compact'));
        const compact = await getDossierText({ ...base, size: 'compact' });
        expect(compact?.text).not.toContain('PROFILE NOTE');
    });

    it('is not rendered once its section is deleted', async () => {
        settingsState.value = {
            ...settingsState.value,
            narrative: NOTE,
            hiddenSections: ['narrative'],
            version: 4,
        };
        computeDossierFacts.mockResolvedValue(heavyFacts('large'));
        expect((await getDossierText({ ...base, size: 'large' }))?.text).not.toContain(
            'PROFILE NOTE',
        );
    });

    it('is scheduled on a cache miss only, in the background, with the locale', async () => {
        computeDossierFacts.mockResolvedValue(heavyFacts('large'));
        await getDossierText({ ...base, size: 'large', locale: 'de', isAdmin: true });
        await getDossierText({ ...base, size: 'large', locale: 'de' });
        expect(maybeScheduleNarrative).toHaveBeenCalledTimes(1);
        expect(maybeScheduleNarrative.mock.calls[0][0]).toMatchObject({
            size: 'large',
            locale: 'de',
            isAdmin: true,
        });
    });

    it('is never scheduled for a shared surface or a switched-off user', async () => {
        await getDossierText({ ...base, size: 'large', sharedSurface: true });
        settingsState.value = { ...settingsState.value, disabled: true, version: 8 };
        await getDossierText({ ...base, size: 'large' });
        expect(maybeScheduleNarrative).not.toHaveBeenCalled();
    });
});

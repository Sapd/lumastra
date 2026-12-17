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
        }),
    },
}));
const computeDossierFacts = vi.fn();
vi.mock('./facts.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./facts.js')>()),
    computeDossierFacts: (...a: unknown[]) => computeDossierFacts(...a),
    loadRecentPlays: async () => [{ title: 'Today Harbour', episode: null }],
}));

const { getDossierText, getRecentPlaysBlock } = await import('./index.js');
const { emptyDossierFacts } = await import('./facts.js');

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

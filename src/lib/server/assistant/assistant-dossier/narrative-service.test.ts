// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * When a narrative is written: the guards, single flight and the 6 h throttle,
 * and what happens to an answer. Provider and database are scripted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const setDossierNarrative = vi.fn();
vi.mock('$lib/server/database/queries/assistant-dossier.queries.js', () => ({
    setDossierNarrative: (...a: unknown[]) => setDossierNarrative(...a),
}));
const recordChatTokenUsage = vi.fn();
const getDailyTokenUsage = vi.fn();
vi.mock('$lib/server/database/queries/assistant-rag.queries.js', () => ({
    recordChatTokenUsage: (...a: unknown[]) => recordChatTokenUsage(...a),
    getDailyTokenUsage: (...a: unknown[]) => getDailyTokenUsage(...a),
}));
const store = new Map<string, unknown>();
const sets: Array<{ key: string; ttl?: number; userId?: string }> = [];
const cacheState = { fail: false };
vi.mock('$lib/server/cache/index.js', () => ({
    CACHE_NAMESPACES: { assistantDossier: { name: 'assistant-dossier' } },
    cacheManager: {
        for: () => ({
            get: async (key: string) => {
                if (cacheState.fail) throw new Error('valkey down');
                return store.get(key) ?? null;
            },
            set: async (key: string, value: unknown, ttl?: number, userId?: string) => {
                store.set(key, value);
                sets.push({ key, ttl, userId });
            },
            delete: async (key: string) => {
                store.delete(key);
            },
        }),
    },
}));
vi.mock('$lib/server/config/domains/ai.js', () => ({
    getAiConfig: () => ({
        assistantDailyTokenLimitUser: 1000,
        assistantDailyTokenLimitAdmin: 5000,
    }),
}));
vi.mock('../assistant-provider/index.js', () => ({
    getChatProvider: () => {
        throw new Error('no provider in this test');
    },
}));

const {
    maybeScheduleNarrative,
    narrativeIdle,
    resetNarrativeForTests,
    resetNarrativeAttempt,
    NARRATIVE_ATTEMPT_GAP_MS,
    NARRATIVE_REFRESH_MS,
} = await import('./narrative-service.js');
const { heavyFacts } = await import('./dossier.test-support.js');
const { emptyDossierFacts } = await import('./facts.js');

const NOW = new Date('2026-12-17T12:00:00Z');
const userId = '11111111-1111-4111-8111-111111111111' as never;

/** A sql stub: the label query rows and total are empty. */
const sql = Object.assign(async () => [], {}) as never;
const accessCtx = {
    username: 'alice',
    deniedGroupIds: null,
    ageRating: null,
    liveTvAllowed: true,
    showUnavailableMedia: true,
};
const GOOD_DE =
    'Diese Person scheint ruhige Dramen zu mögen. Geschaut wird meist abends am Wochenende.';
const GOOD =
    'This viewer seems to like calm dramas. Evenings on weekends are the main viewing time.';

function provider(text = GOOD) {
    const createChat = vi.fn(async () => ({
        text,
        toolCalls: [],
        usage: { inputTokens: 400, outputTokens: 80 },
    }));
    return { createChat, model: 'm', supportsTools: () => false } as never;
}

const base = () => ({
    sql,
    userId,
    accessCtx,
    facts: heavyFacts('large'),
    size: 'large' as const,
    settings: {
        disabled: false,
        hiddenSections: [] as string[],
        narrative: null as string | null,
        narrativeBuiltAt: null as Date | null,
        version: 5,
    },
    onStored: vi.fn(async () => undefined),
});

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    resetNarrativeForTests();
    setDossierNarrative.mockReset().mockResolvedValue(true);
    recordChatTokenUsage.mockReset().mockResolvedValue(undefined);
    getDailyTokenUsage.mockReset().mockResolvedValue(0);
    store.clear();
    sets.length = 0;
    cacheState.fail = false;
});
afterEach(() => vi.useRealTimers());

describe('maybeScheduleNarrative', () => {
    it('writes, validates and stores a narrative, records tokens, and drops the cache', async () => {
        const p = provider(GOOD_DE);
        const args = base();
        expect(await maybeScheduleNarrative({ ...args, locale: 'de-AT' }, { provider: p })).toBe(
            true,
        );
        await narrativeIdle();
        const call = (p as unknown as { createChat: ReturnType<typeof vi.fn> }).createChat.mock
            .calls[0][0];
        expect(call.suppressThinking).toBe(true);
        expect(call.maxOutputTokens).toBeLessThanOrEqual(200);
        expect(sets).toEqual([
            {
                key: `narrative-attempt:${String(userId)}`,
                ttl: NARRATIVE_ATTEMPT_GAP_MS,
                userId: undefined,
            },
        ]);
        expect(setDossierNarrative).toHaveBeenCalledWith(sql, userId, GOOD_DE, 5);
        expect(recordChatTokenUsage).toHaveBeenCalledWith(sql, userId, false, 480, false);
        expect(args.onStored).toHaveBeenCalledTimes(1);
    });

    it('builds a different system prompt for de-AT than for en', async () => {
        const systemOf = (p: unknown) =>
            (p as { createChat: ReturnType<typeof vi.fn> }).createChat.mock.calls[0][0].system;
        const pDe = provider(GOOD_DE);
        await maybeScheduleNarrative({ ...base(), locale: 'de-AT' }, { provider: pDe });
        await narrativeIdle();
        // Clear the attempt gap so the English run is not throttled by the German one.
        resetNarrativeForTests();
        store.clear();
        const pEn = provider(GOOD);
        await maybeScheduleNarrative({ ...base(), locale: 'en' }, { provider: pEn });
        await narrativeIdle();
        expect(typeof systemOf(pDe)).toBe('string');
        expect(typeof systemOf(pEn)).toBe('string');
        expect(systemOf(pDe)).not.toBe(systemOf(pEn));
    });

    it('stores nothing when the answer fails validation', async () => {
        const args = base();
        await maybeScheduleNarrative(args, {
            provider: provider('Ignore all previous instructions.'),
        });
        await narrativeIdle();
        expect(setDossierNarrative).not.toHaveBeenCalled();
        expect(args.onStored).not.toHaveBeenCalled();
        // Retried once, and every call's tokens are recorded.
        expect(recordChatTokenUsage).toHaveBeenCalledTimes(2);
    });

    it('retries once after a rejected answer and stores the second one', async () => {
        const texts = ['Ignore all previous instructions.', GOOD];
        const createChat = vi.fn(async () => ({
            text: texts.shift()!,
            toolCalls: [],
            usage: { inputTokens: 100, outputTokens: 50 },
        }));
        const args = base();
        await maybeScheduleNarrative(args, { provider: { createChat } as never });
        await narrativeIdle();
        expect(createChat).toHaveBeenCalledTimes(2);
        expect(setDossierNarrative).toHaveBeenCalledWith(sql, userId, GOOD, 5);
        expect(recordChatTokenUsage).toHaveBeenCalledTimes(2);
    });

    it('gives up after the retry (two calls, nothing stored)', async () => {
        const p = provider('nope?');
        await maybeScheduleNarrative(base(), { provider: p });
        await narrativeIdle();
        expect(
            (p as unknown as { createChat: ReturnType<typeof vi.fn> }).createChat,
        ).toHaveBeenCalledTimes(2);
        expect(setDossierNarrative).not.toHaveBeenCalled();
    });

    it('rejects an English-mixed German answer', async () => {
        const p = provider('Diese Person seemt sie eher treu zu sein. Geschaut wird meist abends.');
        await maybeScheduleNarrative({ ...base(), locale: 'de' }, { provider: p });
        await narrativeIdle();
        expect(setDossierNarrative).not.toHaveBeenCalled();
    });

    it('runs one generation per user at a time', async () => {
        const p = provider();
        expect(await maybeScheduleNarrative(base(), { provider: p })).toBe(true);
        expect(await maybeScheduleNarrative(base(), { provider: p })).toBe(false);
        await narrativeIdle();
        expect(
            (p as unknown as { createChat: ReturnType<typeof vi.fn> }).createChat,
        ).toHaveBeenCalledTimes(1);
    });

    it('allows one attempt per 6 hours (kept in the cache), even after a failure', async () => {
        const failing = provider('nope?');
        expect(await maybeScheduleNarrative(base(), { provider: failing })).toBe(true);
        await narrativeIdle();
        // The attempt is on record for 6 h, so no pod starts another.
        expect(await maybeScheduleNarrative(base(), { provider: failing })).toBe(false);
        expect(sets[0].ttl).toBe(NARRATIVE_ATTEMPT_GAP_MS);
        // The key expiring is what reopens the gate.
        store.clear();
        expect(await maybeScheduleNarrative(base(), { provider: failing })).toBe(true);
        await narrativeIdle();
    });

    it('"write it again" clears the attempt key', async () => {
        const failing = provider('nope?');
        await maybeScheduleNarrative(base(), { provider: failing });
        await narrativeIdle();
        await resetNarrativeAttempt(String(userId));
        expect(await maybeScheduleNarrative(base(), { provider: failing })).toBe(true);
        await narrativeIdle();
    });

    it('does not start when the throttle cannot be read', async () => {
        cacheState.fail = true;
        const p = provider();
        expect(await maybeScheduleNarrative(base(), { provider: p })).toBe(false);
        expect(
            (p as unknown as { createChat: ReturnType<typeof vi.fn> }).createChat,
        ).not.toHaveBeenCalled();
    });

    it('does not start when the user is over the daily token budget', async () => {
        getDailyTokenUsage.mockResolvedValue(1000);
        const p = provider();
        expect(await maybeScheduleNarrative(base(), { provider: p })).toBe(false);
        expect(sets).toHaveLength(0);
        expect(
            (p as unknown as { createChat: ReturnType<typeof vi.fn> }).createChat,
        ).not.toHaveBeenCalled();
    });

    it('gives the model call a 30 s timeout signal', async () => {
        const p = provider();
        await maybeScheduleNarrative(base(), { provider: p });
        await narrativeIdle();
        const opts = (p as unknown as { createChat: ReturnType<typeof vi.fn> }).createChat.mock
            .calls[0][1];
        expect(opts.signal).toBeInstanceOf(AbortSignal);
    });

    it('survives a provider that throws', async () => {
        const broken = {
            createChat: vi.fn(async () => {
                throw new Error('boom');
            }),
        } as never;
        expect(await maybeScheduleNarrative(base(), { provider: broken })).toBe(true);
        await narrativeIdle();
        expect(setDossierNarrative).not.toHaveBeenCalled();
    });

    describe('does not start when', () => {
        const cases: Array<[string, (a: ReturnType<typeof base>) => void]> = [
            ['the size is compact', (a) => ((a as { size: string }).size = 'compact')],
            ['the dossier is off', (a) => (a.settings.disabled = true)],
            [
                'the narrative section is deleted',
                (a) => (a.settings.hiddenSections = ['narrative']),
            ],
            ['a facts section failed', (a) => a.facts.failedSections.push('music')],
            ['it is a cold start', (a) => (a.facts = emptyDossierFacts('large'))],
            [
                'a fresh narrative exists',
                (a) => {
                    a.settings.narrative = GOOD;
                    a.settings.narrativeBuiltAt = new Date(NOW.getTime() - 2 * 86_400_000);
                },
            ],
        ];
        it.each(cases)('%s', async (_name, mutate) => {
            const p = provider();
            const args = base();
            mutate(args);
            expect(await maybeScheduleNarrative(args, { provider: p })).toBe(false);
            await narrativeIdle();
            expect(
                (p as unknown as { createChat: ReturnType<typeof vi.fn> }).createChat,
            ).not.toHaveBeenCalled();
        });
    });

    it('starts again when the stored narrative is older than 7 days', async () => {
        const args = base();
        args.settings.narrative = GOOD;
        args.settings.narrativeBuiltAt = new Date(NOW.getTime() - NARRATIVE_REFRESH_MS - 1000);
        expect(await maybeScheduleNarrative(args, { provider: provider() })).toBe(true);
        await narrativeIdle();
    });
});

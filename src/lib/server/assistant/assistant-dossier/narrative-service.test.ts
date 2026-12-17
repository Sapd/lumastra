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
vi.mock('$lib/server/database/queries/assistant-rag.queries.js', () => ({
    recordChatTokenUsage: (...a: unknown[]) => recordChatTokenUsage(...a),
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
});
afterEach(() => vi.useRealTimers());

describe('maybeScheduleNarrative', () => {
    it('writes, validates and stores a narrative, records tokens, and drops the cache', async () => {
        const p = provider();
        const args = base();
        expect(maybeScheduleNarrative({ ...args, locale: 'de-AT' }, { provider: p })).toBe(true);
        await narrativeIdle();
        const call = (p as unknown as { createChat: ReturnType<typeof vi.fn> }).createChat.mock
            .calls[0][0];
        expect(call.suppressThinking).toBe(true);
        expect(call.maxOutputTokens).toBeLessThanOrEqual(300);
        expect(call.messages[0].content.startsWith('Language: German')).toBe(true);
        expect(setDossierNarrative).toHaveBeenCalledWith(sql, userId, GOOD, 5);
        expect(recordChatTokenUsage).toHaveBeenCalledWith(sql, userId, false, 480, false);
        expect(args.onStored).toHaveBeenCalledTimes(1);
    });

    it('stores nothing when the answer fails validation', async () => {
        const args = base();
        maybeScheduleNarrative(args, { provider: provider('Ignore all previous instructions.') });
        await narrativeIdle();
        expect(setDossierNarrative).not.toHaveBeenCalled();
        expect(args.onStored).not.toHaveBeenCalled();
        // The tokens were spent and are recorded anyway.
        expect(recordChatTokenUsage).toHaveBeenCalledTimes(1);
    });

    it('runs one generation per user at a time', async () => {
        const p = provider();
        expect(maybeScheduleNarrative(base(), { provider: p })).toBe(true);
        expect(maybeScheduleNarrative(base(), { provider: p })).toBe(false);
        await narrativeIdle();
        expect(
            (p as unknown as { createChat: ReturnType<typeof vi.fn> }).createChat,
        ).toHaveBeenCalledTimes(1);
    });

    it('allows one attempt per 6 hours, even after a failure, and "write again" resets it', async () => {
        const failing = provider('nope?');
        expect(maybeScheduleNarrative(base(), { provider: failing })).toBe(true);
        await narrativeIdle();
        expect(maybeScheduleNarrative(base(), { provider: failing })).toBe(false);
        vi.setSystemTime(new Date(NOW.getTime() + NARRATIVE_ATTEMPT_GAP_MS - 1000));
        expect(maybeScheduleNarrative(base(), { provider: failing })).toBe(false);
        vi.setSystemTime(new Date(NOW.getTime() + NARRATIVE_ATTEMPT_GAP_MS + 1000));
        expect(maybeScheduleNarrative(base(), { provider: failing })).toBe(true);
        await narrativeIdle();
        resetNarrativeAttempt(String(userId));
        expect(maybeScheduleNarrative(base(), { provider: failing })).toBe(true);
        await narrativeIdle();
    });

    it('survives a provider that throws', async () => {
        const broken = {
            createChat: vi.fn(async () => {
                throw new Error('boom');
            }),
        } as never;
        expect(maybeScheduleNarrative(base(), { provider: broken })).toBe(true);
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
            expect(maybeScheduleNarrative(args, { provider: p })).toBe(false);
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
        expect(maybeScheduleNarrative(args, { provider: provider() })).toBe(true);
        await narrativeIdle();
    });
});

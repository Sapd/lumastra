// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Token budget of one assistant question.
 *
 * Every model round resends the system prompt, every tool schema and the
 * history, so their size is paid two or three times per question. This file
 * measures that fixed cost without a model (the provider is scripted, tokens
 * are estimated as characters / 4) and fails when it grows past the budget.
 *
 * It runs `runAssistant` with the REAL registry, the real tools and the real
 * system prompt, in the configuration that has the most of everything: all
 * optional features on, writes on, a client that renders UI blocks.
 *
 * Numbers measured on 2026-12-16 are in
 * docs/superpowers/specs/2026-12-16-homepage-assistant-token-budget.md.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserContext } from '$lib/server/types.js';

vi.mock('$lib/server/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('$lib/server/config')>();
    const configOverrides: Record<string, unknown> = {
        FEATURE_ASSISTANT_WRITES: true,
        FEATURE_DEVICE_AUTH: true,
        FEATURE_ASSISTANT_SHARED_HISTORY: false,
        ASSISTANT_MAX_TOOL_RESULTS: 20,
        ASSISTANT_MAX_ROUNDS: 3,
    };
    const featureOverrides: Record<string, unknown> = {
        sessionsPublic: false,
        audiobooks: true,
        kavita: true,
        personalStats: true,
        textToSound: true,
    };
    const overlay = <T extends object>(target: T, overrides: Record<string, unknown>): T =>
        new Proxy(target, {
            get: (t, key, receiver) =>
                typeof key === 'string' && key in overrides
                    ? overrides[key]
                    : Reflect.get(t, key, receiver),
        });
    return {
        ...actual,
        config: overlay(actual.config, configOverrides),
        features: overlay(actual.features, featureOverrides),
    };
});
const { aiOverrides } = vi.hoisted(() => ({ aiOverrides: {} as Record<string, unknown> }));
vi.mock('$lib/server/config/domains/ai', () => ({
    getAiConfig: () => ({
        assistantName: 'Assistant',
        assistantPersona: '',
        assistantTone: 'balanced',
        assistantProactivity: 'off',
        assistantDailyTokenLimitAdmin: 10_000_000,
        assistantDailyTokenLimitUser: 10_000_000,
        assistantHistoryMaxTurns: 20,
        assistantHistoryMaxChars: 24_000,
        assistantHistoryCompaction: 'truncate',
        assistantRequestsPerMinute: 10,
        assistantMaxConcurrent: 2,
        ...aiOverrides,
    }),
}));
vi.mock('$lib/server/middleware/valkey-rate-limit', () => ({
    checkRateLimit: async () => ({
        allowed: true,
        remaining: 9,
        resetAt: 1_900_000_000,
        total: 10,
    }),
    peekRateLimit: async () => ({ allowed: true, resetAt: 1_900_000_000 }),
}));
vi.mock('$lib/server/cache/valkey', async (importOriginal) => ({
    ...(await importOriginal<typeof import('$lib/server/cache/valkey')>()),
    zAddBoundedExpiring: async () => true,
    zRem: async () => 1,
}));
vi.mock('$lib/server/utils/search-access-context', async (importOriginal) => ({
    ...(await importOriginal<typeof import('$lib/server/utils/search-access-context')>()),
    buildSearchAccessContext: async (_sql: unknown, u: { username: string }) => ({
        username: u.username,
        deniedGroupIds: null,
        ageRating: null,
        liveTvAllowed: true,
        showUnavailableMedia: true,
    }),
}));
vi.mock('$lib/server/assistant/assistant-tools/capability', () => ({
    assistantToolsEnabled: () => true,
}));

/** Invented titles with realistic field sizes (a 300-character overview). */
const row = (n: number) => ({
    media_id: `0000000${n % 10}-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
    primary_ext_id: String(157000 + n),
    title: `The Quiet Meridian ${n}`,
    media_type: n % 3 === 0 ? 'tv' : 'movie',
    overview:
        'A team of explorers travels beyond the edge of the charted sky to find a new home, while those left behind count the years and wonder whether a message sent across such a distance can still mean what it meant when it was written. '
            .repeat(2)
            .slice(0, 300),
    genres: ['Science Fiction', 'Drama', 'Adventure'],
    imdb_rating: 8.4,
    rt_rating: 91,
    rt_audience_score: 88,
    runtime_minutes: n % 3 === 0 ? 42 : 148,
    release_date: '2014-01-01',
    is_available: true,
    can_request: false,
    watched: false,
    similarity: n / 100,
});
vi.mock('$lib/server/database/queries/assistant-rag.queries', () => ({
    getUserRecentRatings: async (_sql: unknown, _userId: unknown, _access: unknown, limit = 20) =>
        Array.from({ length: Math.min(limit, 60) }, (_, i) => ({
            title: `Rated Title Number ${i}`,
            rating: 8,
        })),
    getDailyTokenUsage: async () => 0,
    recordChatTokenUsage: async () => undefined,
    searchMediaByTitle: async () => [row(1)],
    findRelevantMediaByVector: async () => Array.from({ length: 12 }, (_, i) => row(i + 2)),
    findMediaByConstraints: async () => [],
    findMediaByGenre: async () => [],
    findMediaByKeyword: async () => [],
    findMediaByPerson: async () => [],
    getAllProviderKeywords: async () => [],
}));
vi.mock('$lib/server/database/queries/user-watch-history.queries', () => ({
    getRecentWatchedWithTitles: {
        all: async (_sql: unknown, args: { limit: number }) =>
            Array.from({ length: args.limit }, (_, i) => ({ title: `Watched Title Number ${i}` })),
    },
}));
const { storedMessages } = vi.hoisted(() => ({ storedMessages: [] as string[] }));
vi.mock('$lib/server/database/queries/assistant.queries', () => ({
    insertUserMessage: async (_sql: unknown, row: { content: string }) => {
        storedMessages.push(row.content);
    },
    insertAssistantMessage: async (_sql: unknown, row: { content: string }) => {
        storedMessages.push(row.content);
    },
}));
vi.mock('$lib/server/ai/voyage', () => ({
    generateVoyageQueryEmbedding: async () => [0.1, 0.2, 0.3],
}));
vi.mock('$lib/server/services/request-manager.service.js', () => ({
    requestManager: { canRequest: () => true },
}));
vi.mock('openai', () => ({ default: class OpenAI {} }));

// The dossier module is mocked at its edge: the real renderer writes the text
// from a synthetic heavy user, so the test measures the real bytes without a database.
vi.mock('$lib/server/assistant/assistant-dossier/index', async () => {
    const { renderDossier, renderRecentPlays } = await import('./assistant-dossier/render.js');
    const { heavyFacts } = await import('./assistant-dossier/dossier.test-support.js');
    return {
        getDossierText: async (args: { size: 'compact' | 'large'; sharedSurface: boolean }) =>
            args.sharedSurface
                ? null
                : { text: renderDossier(heavyFacts(args.size), args.size), ratings: 18 },
        readDossierSettings: async () => null,
        getRecentPlaysBlock: async () =>
            renderRecentPlays([
                { title: 'Today Harbour', episode: 'S1E2' },
                { title: 'Tonight Film', episode: null },
            ]),
    };
});

const createChat = vi.fn();
vi.mock('$lib/server/assistant/assistant-provider/index', () => ({
    getChatProvider: () => ({
        model: 'test-model',
        createChat: (...a: unknown[]) => createChat(...a),
        createChatStream: vi.fn(),
    }),
}));

const { runAssistant } = await import('./assistant-service.js');
const { ASSISTANT_TOOL_NAMES } = await import('$lib/schemas/assistant-tools.js');

/** The merged tool set (2026-12-16) or the one before it: this file measures both. */
const MERGED = 'SEARCH_MEDIA' in ASSISTANT_TOOL_NAMES;

const user: UserContext = {
    userId: '11111111-1111-4111-8111-111111111111' as UserContext['userId'],
    username: 'alice',
    groups: 'members',
    userGroups: ['members'],
    hasWatchPermission: false,
    hasLiveTvPermission: true,
    hasRequestPermission: true,
    ownerIsAdmin: false,
    maxAgeRating: null,
    isAgeRestricted: false,
    isModerator: false,
    liveTvPriority: 'low',
};

const tokens = (chars: number): number => Math.round(chars / 4);
const toolCall = (name: string, args: unknown) => ({
    text: '',
    toolCalls: [{ id: `call-${name}`, name, argumentsJson: JSON.stringify(args) }],
    providerRaw: null,
    usage: { inputTokens: 0, outputTokens: 0 },
    usageMissing: false,
});
const final = (text: string) => ({
    text,
    toolCalls: [],
    providerRaw: null,
    usage: { inputTokens: 0, outputTokens: 0 },
    usageMissing: false,
});

interface ChatCall {
    system: string;
    tools?: unknown[];
    messages: unknown[];
}
interface Measured {
    rounds: number;
    toolCount: number;
    systemTokens: number;
    toolSchemaTokens: number;
    /** system + tool schemas: what every round pays before anything else. */
    fixedPerRound: number;
    /** Everything sent to the model over all rounds of the question. */
    totalInput: number;
}

/**
 * Run one question against a scripted provider and return what each model
 * call was sent. The loop appends to ONE messages array across rounds, so each
 * call is copied at the moment it is made; reading `mock.calls` afterwards
 * would show every round the final conversation.
 */
async function run(
    input: {
        message: string;
        history?: unknown[];
        systemHint?: string;
        locale?: string;
        maxRounds?: number;
        quick?: boolean;
    },
    script: unknown[],
    asUser: UserContext = user,
): Promise<ChatCall[]> {
    const calls: ChatCall[] = [];
    const steps = [...script];
    createChat.mockReset();
    createChat.mockImplementation(async (req: ChatCall) => {
        calls.push(JSON.parse(JSON.stringify(req)) as ChatCall);
        return steps.shift();
    });
    await runAssistant(
        input as never,
        // `uiCapable` and `turnOrigin` do not exist before the merge and are ignored there.
        { user: asUser, sql: {} as never, uiCapable: true, turnOrigin: 'typed' } as never,
    );
    return calls;
}

async function measure(
    message: string,
    script: unknown[],
    history: Array<{ role: 'user' | 'assistant'; content: string }> = [],
): Promise<Measured> {
    const calls = await run({ message, history }, script);
    expect(calls).toHaveLength(script.length);
    if (process.env.TOKEN_BUDGET_DETAIL) {
        const sizes = ((calls[0].tools ?? []) as Array<{ name: string }>)
            .map((t) => `${t.name}=${JSON.stringify(t).length}`)
            .join(' ');
        console.log(`[token-budget] tool schema chars: ${sizes}`);
    }
    lastCalls = calls;
    const systemTokens = tokens(calls[0].system.length);
    const toolSchemaTokens = tokens(JSON.stringify(calls[0].tools ?? []).length);
    const totalInput = calls.reduce(
        (sum, call) =>
            sum +
            tokens(
                call.system.length +
                    JSON.stringify(call.tools ?? []).length +
                    JSON.stringify(call.messages).length,
            ),
        0,
    );
    return {
        rounds: calls.length,
        toolCount: (calls[0].tools ?? []).length,
        systemTokens,
        toolSchemaTokens,
        fixedPerRound: systemTokens + toolSchemaTokens,
        totalInput,
    };
}

/** Ten earlier turns, as a conversation that was left open would carry. */
const OLD_CONVERSATION = Array.from({ length: 5 }, (_, i) => [
    {
        role: 'user' as const,
        content: `Earlier question number ${i} about something to watch tonight?`,
    },
    {
        role: 'assistant' as const,
        content:
            `Earlier answer number ${i}. ` +
            'Here are a few titles from your library that fit, with a sentence on each about why it matches what you asked for and how long it runs. '.repeat(
                4,
            ),
    },
]).flat();

const FIND_TITLE = [
    toolCall('check_availability', { title: 'Interstellar' }),
    final('Yes, [The Quiet Meridian 1](ref:157001:movie) is in your library.'),
];
const LIKE_X = MERGED
    ? [
          toolCall('search_media', { query: 'like Severance but lighter', maxRuntimeMinutes: 45 }),
          toolCall('show_cards', { refs: ['157003:series', '157006:series'] }),
          final('Two lighter picks are on the cards above.'),
      ]
    : [
          toolCall('search_library', { query: 'like Severance but lighter' }),
          final('Here are a few lighter picks: The Quiet Meridian 3 and The Quiet Meridian 6.'),
      ];
/** The same question when the model writes its answer next to the show_cards call. */
const LIKE_X_ANSWERED_ALONGSIDE = MERGED
    ? [
          toolCall('search_media', { query: 'like Severance but lighter', maxRuntimeMinutes: 45 }),
          {
              ...toolCall('show_cards', { refs: ['157003:series', '157006:series'] }),
              text: 'Two lighter picks are on the cards above.',
          },
      ]
    : [
          toolCall('search_library', { query: 'like Severance but lighter' }),
          final('Here are a few lighter picks: The Quiet Meridian 3 and The Quiet Meridian 6.'),
      ];

const results: Record<string, Measured> = {};
let lastCalls: ChatCall[] = [];

// Braces matter: `mockReset()` returns the mock, and a function returned from
// `beforeEach` is called as a cleanup hook.
beforeEach(() => {
    createChat.mockReset();
});

describe('token budget of one question', () => {
    it('measures three typical questions', async () => {
        results.findTitle = await measure('find Interstellar', FIND_TITLE);
        results.findTitleWithOldHistory = await measure(
            'find Interstellar',
            FIND_TITLE,
            OLD_CONVERSATION,
        );
        results.likeX = await measure('something like Severance but lighter, under 45 min', LIKE_X);
        results.likeXAnsweredAlongside = await measure(
            'something like Severance but lighter, under 45 min',
            LIKE_X_ANSWERED_ALONGSIDE,
        );
        // Printed on purpose: these are the numbers the spec records.
        console.log(
            `[token-budget] ${MERGED ? 'merged' : 'before'} tool set\n` +
                JSON.stringify(results, null, 2),
        );
        expect(results.findTitle.rounds).toBe(2);
    });

    // Before 2026-12-16 the fixed cost was 13,622 tokens per round: 5,918 for
    // the system prompt and 7,704 for 35 tool schemas. The budget below is 41%
    // of that, a little above what was measured after the cut, so that a new
    // sentence fits but a new paragraph does not. Raise it only on purpose.
    // 2026-12-16: +100 tokens for `series_progress` (76 measured), which answers
    // "where am I / next episode" in one call instead of the 5-8 it took before.
    // 2026-12-19: +50 tokens (about 35 measured) for the curated list kinds of
    // `get_lists`: "what's new on <service>" in two calls instead of a guess.
    // 2026-12-19: +10 tokens (9 measured) for `similar_to` `started`: "a series I
    // already started that is like X" ranks the user's own started titles.
    it.runIf(MERGED)('keeps the system prompt plus tool schemas under budget', async () => {
        const m = await measure('find Interstellar', FIND_TITLE);
        expect(m.systemTokens).toBeLessThanOrEqual(2_000);
        expect(m.toolSchemaTokens).toBeLessThanOrEqual(3_860);
        expect(m.fixedPerRound).toBeLessThanOrEqual(5_750);
    });

    // "find Interstellar" cost 27,541 input tokens before (two rounds); 11,206 now.
    it.runIf(MERGED)(
        'a two-round question on a fresh conversation costs under 12.4k input tokens',
        async () => {
            const m = await measure('find Interstellar', FIND_TITLE);
            // 12.1k since 2026-12-16: the no-invented-endings rule (a real
            // answer said "enjoy the finale" of season 5 of 7) is worth its 25 tokens.
            // 12.2k since 2026-12-17: the language and wording rules (mixed-script
            // answers, "the similarity search fell back") are worth their ~80 tokens.
            // 12.3k since 2026-12-17: one line telling the model to answer once
            // tools returned (fewer rounds) is worth its ~15 tokens per round.
            // 12.35k since 2026-12-19: the curated list kinds of `get_lists` (two rounds).
            // 12.4k since 2026-12-19: `similar_to` `started` (about 40 tokens over two rounds).
            expect(m.totalInput).toBeLessThanOrEqual(12_400);
        },
    );

    // --- Prompt caching -------------------------------------------------
    // Providers cache identical prompt prefixes, and with Qwen's template the
    // tool schemas sit inside the system block. One byte that differs between
    // two users, or between today and tomorrow, loses the cache for everyone.

    it.runIf(MERGED)(
        'sends the same system prompt and tools for different users on different days',
        async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                vi.setSystemTime(new Date('2026-12-16T09:00:00Z'));
                const first = await run({ message: 'find Interstellar' }, FIND_TITLE);

                vi.setSystemTime(new Date('2027-03-02T21:30:00Z'));
                const second = await run(
                    { message: 'was läuft heute Abend?', systemHint: 'a hint' },
                    FIND_TITLE,
                    {
                        ...user,
                        userId: '22222222-2222-4222-8222-222222222222' as UserContext['userId'],
                        username: 'bob',
                    },
                );

                expect(second[0].system).toBe(first[0].system);
                expect(JSON.stringify(second[0].tools)).toBe(JSON.stringify(first[0].tools));
                // Nothing that changes per request is in the cached prefix …
                expect(first[0].system).not.toContain('Rated Title Number');
                expect(first[0].system).not.toContain('Watched Title Number');
                // … it is in front of the question instead.
                const turn = String((second[0].messages.at(-1) as { content: string }).content);
                expect(turn).toContain('2027-03-02');
                expect(turn).toContain('Rated Title Number 0');
                expect(turn).toContain('a hint');
            } finally {
                vi.useRealTimers();
            }
        },
    );

    it.runIf(MERGED)('keeps the prefix unchanged across the rounds of one question', async () => {
        await measure('something like Severance but lighter, under 45 min', LIKE_X);
        const systems = new Set(lastCalls.map((c) => c.system));
        const tools = new Set(lastCalls.map((c) => JSON.stringify(c.tools)));
        expect(systems.size).toBe(1);
        expect(tools.size).toBe(1);
        // Each round only APPENDS to the conversation of the round before.
        for (let i = 1; i < lastCalls.length; i++) {
            const before = JSON.stringify(lastCalls[i - 1].messages).slice(0, -1);
            expect(JSON.stringify(lastCalls[i].messages).startsWith(before)).toBe(true);
        }
    });

    it.runIf(MERGED)('serialises the tool list the same way every time it is built', async () => {
        const { buildAssistantTools } = await import('./assistant-tools/registry.js');
        const { buildNeutralToolDefs } = await import('./assistant-tools/to-openai-schema.js');
        const opts = {
            liveTvAllowed: true,
            audiobooksEnabled: true,
            booksEnabled: true,
            calendarViewable: true,
            personalStatsEnabled: true,
            textToSoundEnabled: true,
            writeActionsEnabled: true,
            requestWritesEnabled: true,
            devicesEnabled: true,
            cardBuilder: () => [],
        };
        const a = JSON.stringify(buildNeutralToolDefs(buildAssistantTools(opts)));
        const b = JSON.stringify(buildNeutralToolDefs(buildAssistantTools({ ...opts })));
        expect(a).toBe(b);
        // The order is the registry's, not an accident of object iteration:
        expect(buildAssistantTools(opts).map((t) => t.name)).toEqual(
            buildAssistantTools(opts).map((t) => t.name),
        );
        expect(a).not.toMatch(/"(minLength|maxLength|pattern)"/);
    });
});

describe('answer language and fallback', () => {
    const lastTurn = (calls: ChatCall[]): string =>
        String((calls[0].messages.at(-1) as { content: string }).content);

    it.runIf(MERGED)(
        'puts the configured language next to the question, not in the system prompt',
        async () => {
            const de = await run({ message: 'find Interstellar', locale: 'de' }, FIND_TITLE);
            expect(lastTurn(de)).toContain('Answer in German.');
            expect(de[0].system).not.toContain('Answer in German');
            const en = await run({ message: 'find Interstellar', locale: 'en' }, FIND_TITLE);
            expect(lastTurn(en)).toContain('Answer in English.');
            // The cached prefix is the same for both languages.
            expect(en[0].system).toBe(de[0].system);
        },
    );

    it.runIf(MERGED)('lets a clearly German message win over an English UI', async () => {
        const calls = await run(
            { message: 'Zeig mir bitte etwas Neues für heute Abend', locale: 'en' },
            FIND_TITLE,
        );
        expect(lastTurn(calls)).toContain('Answer in German.');
    });

    it.runIf(MERGED)(
        'adds no directive when no supported locale is known and the message is unclear',
        async () => {
            const calls = await run({ message: 'Stromberg' }, FIND_TITLE);
            expect(lastTurn(calls)).not.toContain('Answer in');
        },
    );

    it.runIf(MERGED)(
        'shows a localized, friendly fallback when the model writes nothing',
        async () => {
            // A silent round, the forced final round and its one retry.
            const silent = [final(''), final(''), final('')];
            createChat.mockReset();
            const results = [];
            for (const locale of ['de', 'en']) {
                const steps = [...silent];
                createChat.mockReset();
                createChat.mockImplementation(async () => steps.shift());
                results.push(
                    await runAssistant(
                        { message: 'find Interstellar', locale } as never,
                        { user, sql: {} as never, uiCapable: true, turnOrigin: 'typed' } as never,
                    ),
                );
            }
            expect(results[0].text).toContain('Versuch es');
            expect(results[1].text).toContain('try again');
            for (const r of results) expect(r.text).not.toMatch(/sorry/i);
        },
    );

    it.runIf(MERGED)('lets one surface use fewer rounds than the configured maximum', async () => {
        const calls = await run({ message: 'find Interstellar', maxRounds: 1 }, [
            toolCall('check_availability', { title: 'Interstellar' }),
            final('Yes, it is here.'),
        ]);
        // One tool round, then the forced answer without tools.
        expect(calls).toHaveLength(2);
        expect((calls[1] as unknown as { toolChoice: string }).toolChoice).toBe('none');
    });

    it.runIf(MERGED)(
        'the quick pass: short-answer rule next to the question, thinking off, nothing stored',
        async () => {
            storedMessages.length = 0;
            const normal = await run(
                { message: 'wann läuft Interstellar', locale: 'de' },
                FIND_TITLE,
            );
            expect(storedMessages).toHaveLength(2);
            storedMessages.length = 0;
            const quick = await run(
                { message: 'wann läuft Interstellar', locale: 'de', quick: true, maxRounds: 1 },
                FIND_TITLE,
            );
            expect(lastTurn(quick)).toContain('1 to 3 short sentences');
            expect(lastTurn(normal)).not.toContain('1 to 3 short sentences');
            // Same cached prefix as a normal question.
            expect(quick[0].system).toBe(normal[0].system);
            for (const call of quick) {
                expect((call as unknown as { suppressThinking?: boolean }).suppressThinking).toBe(
                    true,
                );
            }
            expect(storedMessages).toEqual([]);
        },
    );
});

describe('context size', () => {
    it.runIf(MERGED)(
        'large sends more taste data and the full rule set; compact stays as measured',
        async () => {
            const size = (calls: ChatCall[]) =>
                tokens(calls[0].system.length + JSON.stringify(calls[0].messages).length);
            const compact = await run({ message: 'find Interstellar' }, FIND_TITLE);
            aiOverrides.assistantContextSize = 'large';
            try {
                const large = await run({ message: 'find Interstellar' }, FIND_TITLE);
                expect(large[0].system).toContain('exactNameMatch: false means');
                expect(compact[0].system).not.toContain('exactNameMatch: false means');
                const context = JSON.stringify(large[0].messages);
                expect(context).toContain('Watched Title Number 49');
                expect(context).toContain('Rated Title Number 49');
                expect(JSON.stringify(compact[0].messages)).not.toContain(
                    'Watched Title Number 12',
                );
                // More, but bounded: the large first round stays under twice the compact one.
                expect(size(large)).toBeGreaterThan(size(compact));
                expect(size(large)).toBeLessThan(size(compact) * 2);
                if (process.env.TOKEN_BUDGET_DETAIL) {
                    console.log(
                        `[token-budget] first round compact=${size(compact)} large=${size(large)}`,
                    );
                }
            } finally {
                delete aiOverrides.assistantContextSize;
            }
        },
    );
});

/** Worst case of the compact dossier over today's compact taste blocks. */
const DELTA_LIMIT = 300;

describe('dossier (FEATURE_ASSISTANT_DOSSIER)', () => {
    const lastTurn = (calls: ChatCall[]): string =>
        String((calls[0].messages.at(-1) as { content: string }).content);
    const firstRound = (calls: ChatCall[]): number =>
        tokens(calls[0].system.length + JSON.stringify(calls[0].messages).length);
    const other: UserContext = {
        ...user,
        userId: '22222222-2222-4222-8222-222222222222' as UserContext['userId'],
        username: 'bob',
    };

    it.runIf(MERGED)(
        'off (the default) changes nothing: old taste blocks, no dossier',
        async () => {
            const calls = await run({ message: 'find Interstellar' }, FIND_TITLE);
            expect(calls[0].system).not.toContain('Harbour Number');
            expect(calls[0].system).not.toContain('last <taste_data> block of this prompt');
            expect(lastTurn(calls)).toContain('Rated Title Number 0');
            expect(lastTurn(calls)).toContain('Watched Title Number 0');
            expect(lastTurn(calls)).not.toContain('RECENT');
        },
    );

    it.runIf(MERGED)(
        'on: the dossier ends the system prompt, RECENT rides with the question, the old blocks are gone',
        async () => {
            aiOverrides.assistantDossier = true;
            try {
                const calls = await run({ message: 'find Interstellar' }, FIND_TITLE);
                const system = calls[0].system;
                expect(system).toContain('<taste_data>\nPROFILE:');
                expect(system.endsWith('</taste_data>')).toBe(true);
                // The dossier is the LAST thing in the system prompt, after the static rules.
                expect(system.indexOf('What is data:')).toBeLessThan(system.indexOf('PROFILE:'));
                expect(system).toContain('last <taste_data> block of this prompt');
                const turn = lastTurn(calls);
                expect(turn).toContain('RECENT (last 24 h');
                expect(turn).toContain('"Today Harbour" S1E2');
                // The dossier replaces the old blocks; they are in neither place.
                for (const text of [system, turn]) {
                    expect(text).not.toContain('Rated Title Number');
                    expect(text).not.toContain('Watched Title Number');
                }
            } finally {
                delete aiOverrides.assistantDossier;
            }
        },
    );

    it.runIf(MERGED)(
        'on: the system prompt is identical for two questions of the same user, and changes only for another user',
        async () => {
            aiOverrides.assistantDossier = true;
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                vi.setSystemTime(new Date('2026-12-16T09:00:00Z'));
                const first = await run({ message: 'find Interstellar' }, FIND_TITLE);
                vi.setSystemTime(new Date('2026-12-16T21:30:00Z'));
                const second = await run(
                    { message: 'was läuft heute Abend?', systemHint: 'a hint', locale: 'de' },
                    FIND_TITLE,
                );
                expect(second[0].system).toBe(first[0].system);
                expect(JSON.stringify(second[0].tools)).toBe(JSON.stringify(first[0].tools));
                // Per-request things stay in front of the question.
                expect(lastTurn(second)).toContain('2026-12-16');
                expect(lastTurn(second)).toContain('a hint');
                expect(lastTurn(second)).toContain('RECENT');
                // The rules before the dossier are the same for everybody.
                const rules = (system: string): string =>
                    system.slice(0, system.lastIndexOf('<taste_data>\nPROFILE'));
                expect(rules(first[0].system)).not.toMatch(/20\d\d-\d\d-\d\d/);
                const third = await run({ message: 'find Interstellar' }, FIND_TITLE, other);
                expect(rules(third[0].system)).toBe(rules(first[0].system));
            } finally {
                vi.useRealTimers();
                delete aiOverrides.assistantDossier;
            }
        },
    );

    it.runIf(MERGED)("on: compact stays near today's compact first round", async () => {
        const off = await run({ message: 'find Interstellar' }, FIND_TITLE);
        aiOverrides.assistantDossier = true;
        try {
            const on = await run({ message: 'find Interstellar' }, FIND_TITLE);
            const delta = firstRound(on) - firstRound(off);
            if (process.env.TOKEN_BUDGET_DETAIL) {
                console.log(
                    `[token-budget] first round compact off=${firstRound(off)} dossier=${firstRound(on)} delta=${delta}`,
                );
            }
            // A heavy user with every [C] line full is the worst case of the compact form.
            expect(delta).toBeLessThanOrEqual(DELTA_LIMIT);
        } finally {
            delete aiOverrides.assistantDossier;
        }
    });

    it.runIf(MERGED)('on, large: up to ~6k tokens of dossier, every question', async () => {
        aiOverrides.assistantContextSize = 'large';
        const off = await run({ message: 'find Interstellar' }, FIND_TITLE);
        aiOverrides.assistantDossier = true;
        try {
            const on = await run({ message: 'find Interstellar' }, FIND_TITLE);
            expect(on[0].system).toContain('DROPPED:');
            expect(on[0].system).toContain('WATCHLIST');
            const dossierTokens = tokens(
                on[0].system.length - on[0].system.indexOf('<taste_data>'),
            );
            expect(dossierTokens).toBeLessThanOrEqual(6_000);
            if (process.env.TOKEN_BUDGET_DETAIL) {
                console.log(
                    `[token-budget] first round large off=${firstRound(off)} dossier=${firstRound(on)} dossierTokens=${dossierTokens}`,
                );
            }
        } finally {
            delete aiOverrides.assistantContextSize;
            delete aiOverrides.assistantDossier;
        }
    });

    it.runIf(MERGED)('a shared surface never gets the dossier', async () => {
        aiOverrides.assistantDossier = true;
        try {
            const calls: ChatCall[] = [];
            const steps = [...FIND_TITLE];
            createChat.mockReset();
            createChat.mockImplementation(async (req: ChatCall) => {
                calls.push(JSON.parse(JSON.stringify(req)) as ChatCall);
                return steps.shift();
            });
            await runAssistant(
                { message: 'find Interstellar' } as never,
                { user, sql: {} as never, restricted: true } as never,
            );
            expect(calls[0].system).not.toContain('PROFILE:');
            expect(calls[0].system).not.toContain('last <taste_data> block of this prompt');
            expect(JSON.stringify(calls[0].messages)).not.toContain('RECENT');
        } finally {
            delete aiOverrides.assistantDossier;
        }
    });
});

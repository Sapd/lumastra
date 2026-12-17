// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A model can emit any number of tool calls in one round, and `dispatch.ts`
 * runs a round's calls in parallel. Without a cap one prompt fans out into
 * dozens of embedding calls + vector queries per round, or a bulk write storm.
 */
import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { FINAL_ANSWER_NUDGE, runAssistantToolLoop } from './dispatch.js';
import type { AssistantTool, AssistantToolContext } from './types.js';
import type { ChatProvider, ChatResult } from '../assistant-provider/types.js';

const calls = (name: string, n: number): ChatResult['toolCalls'] =>
    Array.from({ length: n }, (_, i) => ({ id: `${name}-${i}`, name, argumentsJson: '{}' }));

function result(toolCalls: ChatResult['toolCalls'], text = ''): ChatResult {
    return {
        text,
        toolCalls,
        providerRaw: null,
        usage: { inputTokens: 1, outputTokens: 1 },
        usageMissing: false,
    };
}

function makeTool(
    name: string,
    execute: () => void,
    writeClass?: AssistantTool['writeClass'],
): AssistantTool {
    return {
        name,
        description: name,
        argsSchema: z.object({}),
        ...(writeClass ? { writeClass } : {}),
        execute: async () => {
            execute();
            return { summaryForModel: '{"ok":true}' };
        },
    };
}

function run(tool: AssistantTool, script: ChatResult[]) {
    const createChat = vi.fn();
    for (const r of script) createChat.mockResolvedValueOnce(r);
    createChat.mockResolvedValue(result([], 'done'));
    const provider = {
        model: 'm',
        supportsTools: () => true,
        createChat,
        createChatStream: vi.fn(),
    } as unknown as ChatProvider;
    return runAssistantToolLoop({
        provider,
        systemPrompt: 's',
        userMessage: 'q',
        tools: [tool],
        ctx: {} as AssistantToolContext,
    });
}

describe('tool-call caps', () => {
    it('executes at most 8 calls from one round', async () => {
        const execute = vi.fn();
        const loop = await run(makeTool('search_library', execute), [
            result(calls('search_library', 100)),
        ]);
        expect(execute).toHaveBeenCalledTimes(8);
        expect(loop.toolCallCount).toBe(8);
    });

    it('executes at most 16 calls across one invocation', async () => {
        const execute = vi.fn();
        await run(makeTool('search_library', execute), [
            result(calls('search_library', 8)),
            result(calls('search_library', 8)),
            result(calls('search_library', 8)),
        ]);
        expect(execute.mock.calls.length).toBeLessThanOrEqual(16);
    });

    it('answers a refused call with an error the model can read', async () => {
        const createChat = vi.fn();
        createChat.mockResolvedValueOnce(result(calls('search_library', 10)));
        createChat.mockResolvedValue(result([], 'done'));
        const provider = {
            model: 'm',
            supportsTools: () => true,
            createChat,
            createChatStream: vi.fn(),
        } as unknown as ChatProvider;
        await runAssistantToolLoop({
            provider,
            systemPrompt: 's',
            userMessage: 'q',
            tools: [makeTool('search_library', () => undefined)],
            ctx: {} as AssistantToolContext,
        });
        const second = createChat.mock.calls[1][0] as {
            messages: Array<{ role: string; content?: string }>;
        };
        const toolMessages = second.messages.filter((m) => m.role === 'tool');
        expect(toolMessages).toHaveLength(10);
        expect(toolMessages[9].content).toContain('too many tool calls');
    });

    it('executes at most 3 write calls in one invocation', async () => {
        const execute = vi.fn();
        await run(makeTool('mark_watched', execute, 'direct'), [result(calls('mark_watched', 6))]);
        expect(execute).toHaveBeenCalledTimes(3);
    });

    it('counts proposals of confirmed-class tools against the same cap', async () => {
        const execute = vi.fn();
        await run(makeTool('create_request', execute, 'confirmed'), [
            result(calls('create_request', 6)),
        ]);
        expect(execute).toHaveBeenCalledTimes(3);
    });

    it('does not apply the write cap to a tool without a write class', async () => {
        const execute = vi.fn();
        await run(makeTool('search_media', execute), [result(calls('search_media', 6))]);
        expect(execute).toHaveBeenCalledTimes(6);
    });
});

describe('a round that ends without text', () => {
    it('asks once more with thinking off instead of returning an empty answer', async () => {
        const createChat = vi
            .fn()
            .mockResolvedValueOnce(result(calls('search_library', 1)))
            .mockResolvedValueOnce(result([], ''))
            .mockResolvedValueOnce(result([], 'Here is your answer.'));
        const provider = {
            model: 'm',
            supportsTools: () => true,
            createChat,
            createChatStream: vi.fn(),
        } as unknown as ChatProvider;
        const loop = await runAssistantToolLoop({
            provider,
            systemPrompt: 's',
            userMessage: 'q',
            tools: [makeTool('search_library', () => {})],
            ctx: {} as AssistantToolContext,
        });
        expect(loop.finalText).toBe('Here is your answer.');
        expect(createChat).toHaveBeenCalledTimes(3);
        const last = createChat.mock.calls[2][0] as {
            toolChoice: string;
            suppressThinking: boolean;
        };
        expect(last.toolChoice).toBe('none');
        expect(last.suppressThinking).toBe(true);
    });
});

describe('the line after tool results', () => {
    it('is appended to the last tool result of each round, outside the fence', async () => {
        const createChat = vi
            .fn()
            .mockResolvedValueOnce(result(calls('search_library', 2)))
            .mockResolvedValueOnce(result([], 'Fertig.'));
        const provider = {
            model: 'm',
            supportsTools: () => true,
            createChat,
            createChatStream: vi.fn(),
        } as unknown as ChatProvider;
        await runAssistantToolLoop({
            provider,
            systemPrompt: 's',
            userMessage: 'q',
            tools: [makeTool('search_library', () => {})],
            ctx: {} as AssistantToolContext,
            afterToolResults: 'Answer in German.',
        });
        const second = createChat.mock.calls[1][0] as {
            messages: { role: string; content?: string }[];
        };
        const toolMessages = second.messages.filter((m) => m.role === 'tool');
        expect(toolMessages).toHaveLength(2);
        expect(toolMessages[0].content).not.toContain('Answer in German.');
        expect(toolMessages[1].content?.endsWith('</tool_result>\nAnswer in German.')).toBe(true);
    });
});

describe('an empty forced final answer', () => {
    it('is asked once more without tools before giving up', async () => {
        const createChat = vi
            .fn()
            .mockResolvedValueOnce(result(calls('search_library', 1)))
            .mockResolvedValueOnce(result([], ''))
            .mockResolvedValueOnce(result([], ''))
            .mockResolvedValueOnce(result([], 'Loriot, 24 minutes an episode.'));
        const provider = {
            model: 'm',
            supportsTools: () => true,
            createChat,
            createChatStream: vi.fn(),
        } as unknown as ChatProvider;
        const loop = await runAssistantToolLoop({
            provider,
            systemPrompt: 's',
            userMessage: 'q',
            tools: [makeTool('search_library', () => {})],
            ctx: {} as AssistantToolContext,
        });
        expect(loop.finalText).toBe('Loriot, 24 minutes an episode.');
        expect(createChat).toHaveBeenCalledTimes(4);
        const retry = createChat.mock.calls[3][0] as {
            tools?: unknown;
            toolChoice?: unknown;
            messages: { role: string; content?: unknown }[];
        };
        expect(retry.tools).toBeUndefined();
        expect(retry.toolChoice).toBeUndefined();
        expect(retry.messages.at(-1)).toEqual({ role: 'user', content: FINAL_ANSWER_NUDGE });
    });

    it('stops after the one retry', async () => {
        const createChat = vi
            .fn()
            .mockResolvedValueOnce(result(calls('search_library', 1)))
            .mockResolvedValue(result([], ''));
        const provider = {
            model: 'm',
            supportsTools: () => true,
            createChat,
            createChatStream: vi.fn(),
        } as unknown as ChatProvider;
        const loop = await runAssistantToolLoop({
            provider,
            systemPrompt: 's',
            userMessage: 'q',
            tools: [makeTool('search_library', () => {})],
            ctx: {} as AssistantToolContext,
        });
        expect(loop.finalText).toBe('');
        expect(createChat).toHaveBeenCalledTimes(4);
    });
});

describe('the failed-call cap', () => {
    const failing: AssistantTool = {
        name: 'search_media',
        description: 'x',
        argsSchema: z.object({}),
        execute: async () => {
            throw new Error('embeddings down');
        },
    };

    function runFailing(script: ChatResult[], tools: AssistantTool[] = [failing]) {
        const createChat = vi.fn();
        for (const r of script) createChat.mockResolvedValueOnce(r);
        createChat.mockResolvedValue(
            result([], 'I could not look that up, but here is what I know.'),
        );
        const provider = {
            model: 'm',
            supportsTools: () => true,
            createChat,
            createChatStream: vi.fn(),
        } as unknown as ChatProvider;
        const promise = runAssistantToolLoop({
            provider,
            systemPrompt: 's',
            userMessage: 'q',
            tools,
            ctx: {} as AssistantToolContext,
            maxRounds: 5,
        });
        return { createChat, promise };
    }

    it('goes to the forced final answer after two failed calls, without another tool round', async () => {
        const { createChat, promise } = runFailing([
            result(calls('search_media', 1)),
            result(calls('search_media', 1)),
        ]);
        const loop = await promise;
        // Two tool rounds, then the forced answer (maxRounds is 5: the cap, not the round limit, stops it).
        expect(createChat).toHaveBeenCalledTimes(3);
        expect(loop.toolCallCount).toBe(2);
        const last = createChat.mock.calls[2][0] as {
            toolChoice: string;
            suppressThinking: boolean;
        };
        expect(last.toolChoice).toBe('none');
        expect(last.suppressThinking).toBe(true);
        expect(loop.finalText).toContain('could not look that up');
    });

    it('tells the model in the tool result to answer now', async () => {
        const { createChat, promise } = runFailing([result(calls('search_media', 2))]);
        await promise;
        const forcedCall = createChat.mock.calls[1][0] as {
            messages: Array<{ role: string; content?: string }>;
        };
        const toolMessages = forcedCall.messages.filter((m) => m.role === 'tool');
        expect(toolMessages).toHaveLength(2);
        expect(toolMessages[0].content).not.toContain('Answer now');
        expect(toolMessages[1].content).toContain('Answer now');
    });

    it('counts unknown tools and invalid arguments as failures', async () => {
        const strict: AssistantTool = {
            name: 'strict',
            description: 'x',
            argsSchema: z.object({ q: z.string() }),
            execute: async () => ({ summaryForModel: '{}' }),
        };
        const { createChat, promise } = runFailing(
            [
                result([
                    { id: 'a', name: 'nope', argumentsJson: '{}' },
                    { id: 'b', name: 'strict', argumentsJson: '{}' },
                ]),
            ],
            [strict],
        );
        await promise;
        expect(createChat).toHaveBeenCalledTimes(2);
    });

    it('does not stop after a single failure', async () => {
        const { createChat, promise } = runFailing([
            result(calls('search_media', 1)),
            result([], 'Answer after one failure.'),
        ]);
        const loop = await promise;
        expect(loop.finalText).toBe('Answer after one failure.');
        expect(createChat).toHaveBeenCalledTimes(2);
    });

    it('counts failures in a row: a successful round resets the count', async () => {
        let n = 0;
        const flaky: AssistantTool = {
            name: 'flaky',
            description: 'x',
            argsSchema: z.object({}),
            execute: async () => {
                n++;
                if (n % 2 === 1) throw new Error('down');
                return { summaryForModel: '{"ok":true}' };
            },
        };
        // fail, ok, fail, ok, fail: five rounds, never two in a row.
        const { createChat, promise } = runFailing(
            [
                ...Array.from({ length: 5 }, () => result(calls('flaky', 1))),
                result([], 'Finished.'),
            ],
            [flaky],
        );
        const loop = await promise;
        expect(loop.finalText).toBe('Finished.');
        expect(loop.toolCallCount).toBe(5);
        expect(createChat).toHaveBeenCalledTimes(6);
    });

    it('does not count successful calls or cap refusals as failures', async () => {
        const execute = vi.fn();
        const { createChat, promise } = runFailing(
            [result(calls('ok_tool', 12)), result([], 'Done.')],
            [makeTool('ok_tool', execute)],
        );
        const loop = await promise;
        expect(loop.finalText).toBe('Done.');
        expect(createChat).toHaveBeenCalledTimes(2);
    });
});

describe('the card cap', () => {
    const rows = [
        ...Array.from({ length: 10 }, (_, i) => ({
            media_id: `uuid-${i}`,
            primary_ext_id: String(100 + i),
            title: `Title ${i}`,
            media_type: 'movie',
        })),
        // Stored as "tv", linked as "series".
        { media_id: 'uuid-tv', primary_ext_id: '123', title: 'Linked Series', media_type: 'tv' },
    ];
    const searchTool: AssistantTool = {
        name: 'search_media',
        description: 'x',
        argsSchema: z.object({}),
        execute: async () => ({ summaryForModel: '{}', media: rows as never }),
    };

    function runSearch(finalText: string, userMessage = 'q') {
        const createChat = vi
            .fn()
            .mockResolvedValueOnce(result(calls('search_media', 1)))
            .mockResolvedValueOnce(result([], finalText));
        const provider = {
            model: 'm',
            supportsTools: () => true,
            createChat,
            createChatStream: vi.fn(),
        } as unknown as ChatProvider;
        return runAssistantToolLoop({
            provider,
            systemPrompt: 's',
            userMessage: userMessage,
            tools: [searchTool],
            ctx: {} as AssistantToolContext,
        });
    }

    it('shows at most six cards for titles the answer does not link', async () => {
        const loop = await runSearch('Here are some.');
        expect(loop.mediaForCards).toHaveLength(6);
    });

    it('never cuts a title the answer links, and ranks it first', async () => {
        const loop = await runSearch(
            'Try [Title 0](ref:100:movie), [Title 1](ref:101:movie) and [Title 2](ref:102:movie), [Title 3](ref:103:movie), [Title 4](ref:104:movie), [Title 5](ref:105:movie), [Title 9](ref:109:movie).',
        );
        expect(loop.mediaForCards).toHaveLength(7);
        expect(loop.mediaForCards.map((r) => r.title)).toContain('Title 9');
        expect(loop.mediaForCards[6].title).toBe('Title 9');
    });

    it('keeps a linked series (stored as tv, linked as :series) under the cap', async () => {
        const loop = await runSearch('Start with [Linked Series](ref:123:series).');
        expect(loop.mediaForCards.map((r) => r.title)).toContain('Linked Series');
        expect(loop.mediaForCards[0].title).toBe('Linked Series');
        expect(loop.mediaForCards).toHaveLength(6);
    });

    it('keeps titles the answer writes without a link, in text order', async () => {
        const loop = await runSearch('Try **Title 9** first, then **Title 2**. Title 4 fits too.');
        expect(loop.mediaForCards.slice(0, 3).map((r) => r.title)).toEqual([
            'Title 9',
            'Title 2',
            'Title 4',
        ]);
    });

    it('does not let a link on the title the user asked about pick another card', async () => {
        const loop = await runSearch(
            'Like [Asked Show](ref:101:movie) fits **Title 7** and **Title 3**.',
            'Something like Asked Show, das ich noch nicht kenne',
        );
        expect(loop.mediaForCards.slice(0, 2).map((r) => r.title)).toEqual(['Title 7', 'Title 3']);
    });
});

describe('identical client actions', () => {
    it('shows one button when the model asks for the same help twice in a round', async () => {
        const tool: AssistantTool = {
            name: 'app_help',
            description: 'app_help',
            argsSchema: z.object({}),
            execute: async () => ({
                summaryForModel: '{"ok":true}',
                ui: [{ type: 'client_action', action: 'open_dialog', dialog: 'jellyfin_connect' }],
            }),
        };
        const loop = await run(tool, [result(calls('app_help', 2))]);
        expect(loop.toolCallCount).toBe(2);
        expect(loop.uiBlocks).toEqual([
            { type: 'client_action', action: 'open_dialog', dialog: 'jellyfin_connect' },
        ]);
    });
});

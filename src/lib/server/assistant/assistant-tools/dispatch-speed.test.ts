// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Speed: tools of one round run concurrently (order kept, one failure does not
 * stop the rest), the last allowed round answers, trivial inputs use no tools,
 * prefetched tools run before round 1, and the loop reports its timing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { runAssistantToolLoop } from './dispatch.js';
import type { AssistantTool, AssistantToolContext } from './types.js';
import type { ChatProvider, ChatResult } from '../assistant-provider/types.js';

function result(toolCalls: ChatResult['toolCalls'], text = ''): ChatResult {
    return {
        text,
        toolCalls,
        providerRaw: null,
        usage: { inputTokens: 1, outputTokens: 1 },
        usageMissing: false,
    };
}
const call = (id: string, name: string, args = '{}') => ({ id, name, argumentsJson: args });

function providerOf(script: ChatResult[]) {
    const createChat = vi.fn();
    for (const r of script) createChat.mockResolvedValueOnce(r);
    createChat.mockResolvedValue(result([], 'done'));
    const provider = {
        model: 'm',
        supportsTools: () => true,
        createChat,
        createChatStream: vi.fn(),
    } as unknown as ChatProvider;
    return { provider, createChat };
}

function tool(
    name: string,
    run: (args: { n?: number }) => Promise<string>,
    extra: Partial<AssistantTool> = {},
): AssistantTool {
    return {
        name,
        description: name,
        argsSchema: z.object({ n: z.number().optional() }),
        execute: async (args) => ({ summaryForModel: await run(args as { n?: number }) }),
        ...extra,
    } as AssistantTool;
}

const ctx = {} as AssistantToolContext;
const base = { systemPrompt: 's', userMessage: 'q', ctx };

describe('parallel tool execution', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('runs a round concurrently, keeps result order, and survives one failure', async () => {
        const started: string[] = [];
        const finished: string[] = [];
        let startedAtFirstFinish: string[] | null = null;
        const delays: Record<string, number> = { slow: 40, fast: 1, boom: 5 };
        const mk = (name: string) =>
            tool(name, async () => {
                started.push(name);
                await new Promise((r) => setTimeout(r, delays[name]));
                if (startedAtFirstFinish === null) startedAtFirstFinish = [...started];
                if (name === 'boom') throw new Error('db exploded');
                finished.push(name);
                return `{"tool":"${name}"}`;
            });
        const { provider, createChat } = providerOf([
            result([call('1', 'slow'), call('2', 'boom'), call('3', 'fast')]),
        ]);
        const pending = runAssistantToolLoop({
            ...base,
            provider,
            tools: [mk('slow'), mk('boom'), mk('fast')],
        });
        await vi.runAllTimersAsync();
        const loop = await pending;
        // All three had started before the first one finished: the round runs
        // concurrently, not one tool after another.
        expect(startedAtFirstFinish).toEqual(['slow', 'boom', 'fast']);
        expect(finished).toEqual(['fast', 'slow']);
        const second = createChat.mock.calls[1][0] as {
            messages: Array<{ role: string; toolCallId?: string; content?: string }>;
        };
        const toolMsgs = second.messages.filter((m) => m.role === 'tool');
        expect(toolMsgs.map((m) => m.toolCallId)).toEqual(['1', '2', '3']);
        expect(toolMsgs[0].content).toContain('"tool":"slow"');
        expect(toolMsgs[1].content).toContain('failed');
        expect(toolMsgs[1].content).not.toContain('db exploded');
        expect(toolMsgs[2].content).toContain('"tool":"fast"');
        expect(loop.finalText).toBe('done');
        const timing = loop.timing.rounds[0];
        expect(timing.tools.map((t) => t.name).sort()).toEqual(['boom', 'fast', 'slow']);
        expect(timing.tools.find((t) => t.name === 'boom')?.ok).toBe(false);
    });
});

describe('rounds and tool_choice', () => {
    it('answers on the last allowed round with tool_choice none, no extra forced round', async () => {
        const t = tool('search_media', async () => '{}');
        const { provider, createChat } = providerOf([
            result([call('1', 'search_media')]),
            result([], 'the answer'),
        ]);
        const loop = await runAssistantToolLoop({
            ...base,
            provider,
            tools: [t],
            maxRounds: 2,
            answerOnLastRound: true,
        });
        expect(loop.finalText).toBe('the answer');
        expect(loop.rounds).toBe(2);
        expect(createChat).toHaveBeenCalledTimes(2);
        const req = (i: number) =>
            createChat.mock.calls[i][0] as { toolChoice: string; suppressThinking?: boolean };
        expect(req(0).toolChoice).toBe('auto');
        expect(req(1).toolChoice).toBe('none');
        expect(req(1).suppressThinking).toBe(true);
    });

    it('does not run tool calls a model emits despite tool_choice none', async () => {
        const run = vi.fn(async () => '{}');
        const { provider } = providerOf([
            result([call('1', 'search_media')]),
            result([call('2', 'search_media')], 'text with the call'),
        ]);
        const loop = await runAssistantToolLoop({
            ...base,
            provider,
            tools: [tool('search_media', run)],
            maxRounds: 2,
            answerOnLastRound: true,
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(loop.finalText).toBe('text with the call');
    });

    it('keeps tool_choice auto on every round when the option is off', async () => {
        const { provider, createChat } = providerOf([
            result([call('1', 'search_media')]),
            result([], 'x'),
        ]);
        await runAssistantToolLoop({
            ...base,
            provider,
            tools: [tool('search_media', async () => '{}')],
            maxRounds: 2,
        });
        expect((createChat.mock.calls[1][0] as { toolChoice: string }).toolChoice).toBe('auto');
    });

    it('a single-round limit still runs tools in round 1', async () => {
        const run = vi.fn(async () => '{}');
        const { provider, createChat } = providerOf([result([call('1', 'search_media')])]);
        await runAssistantToolLoop({
            ...base,
            provider,
            tools: [tool('search_media', run)],
            maxRounds: 1,
            answerOnLastRound: true,
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect((createChat.mock.calls[0][0] as { toolChoice: string }).toolChoice).toBe('auto');
    });

    it('answerWithoutTools sends tool_choice none from round 1 (greetings)', async () => {
        const { provider, createChat } = providerOf([result([], 'Hi!')]);
        const loop = await runAssistantToolLoop({
            ...base,
            provider,
            tools: [tool('search_media', async () => '{}')],
            answerWithoutTools: true,
        });
        expect(loop.finalText).toBe('Hi!');
        expect(loop.rounds).toBe(1);
        expect((createChat.mock.calls[0][0] as { toolChoice: string }).toolChoice).toBe('none');
    });
});

describe('prefetch', () => {
    it('runs the tool before round 1 and puts its result in front of the question', async () => {
        const run = vi.fn(async (args: { n?: number }) => `{"progress":${args.n}}`);
        const { provider, createChat } = providerOf([result([], 'You are at S1E2.')]);
        const loop = await runAssistantToolLoop({
            ...base,
            provider,
            tools: [tool('series_progress', run)],
            prefetch: [{ name: 'series_progress', args: { n: 7 } }],
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(loop.rounds).toBe(1);
        expect(loop.toolNames).toEqual(['series_progress']);
        expect(loop.timing.prefetch.map((t) => t.name)).toEqual(['series_progress']);
        const req = createChat.mock.calls[0][0] as {
            messages: Array<{ role: string; content: string }>;
        };
        const user = req.messages.at(-1)!.content;
        expect(user).toContain('<tool_result name="series_progress">');
        expect(user).toContain('"progress":7');
        expect(user.indexOf('<tool_result')).toBeLessThan(user.indexOf('<user_message>'));
    });

    it('a failing prefetched tool does not break the turn', async () => {
        const { provider } = providerOf([result([], 'ok')]);
        const loop = await runAssistantToolLoop({
            ...base,
            provider,
            tools: [
                tool('series_progress', async () => {
                    throw new Error('x');
                }),
            ],
            prefetch: [{ name: 'series_progress', args: {} }],
        });
        expect(loop.finalText).toBe('ok');
    });
});

describe('timing', () => {
    it('reports one entry per model round with model ms and tools', async () => {
        const { provider } = providerOf([result([call('1', 'a')]), result([], 'done')]);
        const loop = await runAssistantToolLoop({
            ...base,
            provider,
            tools: [tool('a', async () => '{}')],
        });
        expect(loop.timing.rounds.map((r) => r.round)).toEqual([1, 2]);
        expect(loop.timing.rounds[0].tools.map((t) => t.name)).toEqual(['a']);
        expect(loop.timing.rounds[1].tools).toEqual([]);
        expect(loop.timing.totalMs).toBeGreaterThanOrEqual(0);
    });

    it('reports time to first token when streaming', async () => {
        const createChatStream = vi.fn(
            async (
                _req: unknown,
                opts: { onDelta: (d: { type: 'text'; delta: string }) => void },
            ) => {
                await new Promise((r) => setTimeout(r, 10));
                opts.onDelta({ type: 'text', delta: 'Hi' });
                return result([], 'Hi');
            },
        );
        const provider = {
            model: 'm',
            supportsTools: () => true,
            createChat: vi.fn(),
            createChatStream,
        } as unknown as ChatProvider;
        const loop = await runAssistantToolLoop({
            ...base,
            provider,
            tools: [],
            onEvent: () => undefined,
        });
        expect(loop.timing.rounds[0].firstTokenMs).toBeGreaterThanOrEqual(5);
    });
});

describe('like-X nudge in the search result', () => {
    const run = async (userMessage: string, tools: AssistantTool[]) => {
        const { provider, createChat } = providerOf([
            result([call('1', 'search_media')]),
            result([], 'the answer'),
        ]);
        await runAssistantToolLoop({ ...base, userMessage, provider, tools });
        const second = createChat.mock.calls[1][0] as {
            messages: Array<{ role: string; content?: string }>;
        };
        return second.messages.filter((m) => m.role === 'tool')[0].content ?? '';
    };

    it('tells the model to call similar_to when a plain search answers a "like X" question', async () => {
        const content = await run('Ein Anime wie Dusk Atlas, den ich noch nicht kenne', [
            tool('search_media', async () => '{"rows":[]}'),
            tool('similar_to', async () => '{}'),
        ]);
        expect(content).toContain('call similar_to with that title');
        expect(content).toContain('"Dusk Atlas"');
    });

    it('adds nothing for other questions or without the similar_to tool', async () => {
        const plain = await run('Was läuft heute Abend', [
            tool('search_media', async () => '{"rows":[]}'),
            tool('similar_to', async () => '{}'),
        ]);
        expect(plain).not.toContain('similar_to');
        const noTool = await run('Ein Anime wie Dusk Atlas', [
            tool('search_media', async () => '{"rows":[]}'),
        ]);
        expect(noTool).not.toContain('similar_to');
    });
});

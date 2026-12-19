// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/** The assistant's conversation state, without the component. Example titles are invented. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantStreamHandlers } from '$lib/api/ai';

const getAssistantHistory = vi.fn();
const sendAssistantMessage = vi.fn();
const streams: Array<{ handlers: AssistantStreamHandlers; finish: () => void }> = [];
vi.mock('$lib/api/ai', () => ({
    getAssistantHistory: (...a: unknown[]) => getAssistantHistory(...a),
    sendAssistantMessage: (...a: unknown[]) => sendAssistantMessage(...a),
    sendAssistantMessageStream: (_payload: unknown, handlers: AssistantStreamHandlers) =>
        new Promise<void>((resolve) => streams.push({ handlers, finish: resolve })),
    assistantHistoryToSend: (messages: Array<{ role: string; content: string }>) =>
        messages.map(({ role, content }) => ({ role, content })),
}));
vi.mock('$lib/stores/watch-navigation', () => ({ navigateToWatch: vi.fn() }));

import {
    AssistantChat,
    HISTORY_CUTOFF_KEY,
    STALL_MS,
    UNDO_MS,
    answerMovies,
    finishedLabel,
    historyCutoffKey,
    type ChatHost,
} from './assistant-chat.svelte.js';

function makeHost(overrides: Partial<ChatHost> = {}): ChatHost {
    return {
        cutoffKey: () => historyCutoffKey({ userId: 'u-1' }),
        hasDraft: () => false,
        isOpen: () => true,
        closePanel: vi.fn(),
        clearDraft: vi.fn(),
        pinQuestion: vi.fn(),
        layoutChanged: vi.fn(),
        textShown: vi.fn(),
        scrollToEnd: vi.fn(),
        focusInput: vi.fn(),
        historyTurns: () => undefined,
        ...overrides,
    };
}

const done = (response: string) => ({
    response,
    recommendedMovies: [],
    rateLimit: { remaining: 1, limit: 1, isAdmin: false },
});

beforeEach(() => {
    streams.length = 0;
    localStorage.clear();
    getAssistantHistory.mockReset().mockResolvedValue({ data: { messages: [] }, error: null });
    sendAssistantMessage.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('pure helpers', () => {
    it('keys the cutoff per user', () => {
        expect(historyCutoffKey({ userId: 'u-1', username: 'alice' })).toBe(
            `${HISTORY_CUTOFF_KEY}:u-1`,
        );
        expect(historyCutoffKey({ username: 'alice' })).toBe(`${HISTORY_CUTOFF_KEY}:alice`);
        expect(historyCutoffKey(undefined)).toBe(`${HISTORY_CUTOFF_KEY}:anonymous`);
    });

    it('turns an ellipsis into the tick position', () => {
        expect(finishedLabel('Checking your lists…')).toBe('Checking your lists');
        expect(finishedLabel('Looking...')).toBe('Looking');
    });

    it('links an answer to the recommended titles, else to the cards shown with it', () => {
        const movie = { title: 'The Long Harbour' } as never;
        expect(answerMovies([movie], undefined)).toEqual([movie]);
        expect(
            answerMovies([], [{ type: 'cards', layout: 'carousel', items: [movie] } as never]),
        ).toEqual([movie]);
        expect(answerMovies(undefined, undefined)).toEqual([]);
    });
});

describe('history', () => {
    it('sets the restored turns aside in earlier, passing the stored cutoff; continueEarlier puts them on screen and scrolls to the end', async () => {
        const cutoff = '2026-12-01T10:00:00.000Z';
        localStorage.setItem(historyCutoffKey({ userId: 'u-1' }), cutoff);
        getAssistantHistory.mockResolvedValue({
            data: {
                messages: [
                    { role: 'user', content: 'hi', createdAt: new Date().toISOString() },
                    { role: 'assistant', content: 'hello', createdAt: new Date().toISOString() },
                ],
            },
            error: null,
        });
        const host = makeHost();
        const chat = new AssistantChat(host);
        await chat.restoreHistory();
        expect(getAssistantHistory.mock.calls[0][1]).toBe(cutoff);
        // Every open starts fresh: the restored turns wait behind "Continue earlier conversation".
        expect(chat.messages).toEqual([]);
        expect(chat.earlier?.map((message) => message.content)).toEqual(['hi', 'hello']);
        expect(chat.earlier?.every((message) => message.restored)).toBe(true);
        expect(chat.emptyReady).toBe(true);

        vi.mocked(host.scrollToEnd).mockClear();
        await chat.continueEarlier();
        expect(chat.messages.map((message) => message.content)).toEqual(['hi', 'hello']);
        expect(chat.messages.every((message) => message.restored)).toBe(true);
        expect(chat.earlier).toBeNull();
        expect(host.scrollToEnd).toHaveBeenCalled();
    });

    it('sets a quiet conversation aside and starts fresh with a cutoff on the first turn', async () => {
        const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
        getAssistantHistory.mockResolvedValue({
            data: { messages: [{ role: 'user', content: 'old', createdAt: old }] },
            error: null,
        });
        const chat = new AssistantChat(makeHost());
        await chat.restoreHistory();
        expect(chat.messages).toEqual([]);
        expect(chat.earlier?.[0].content).toBe('old');

        const turn = chat.ask('new question', 'typed');
        expect(localStorage.getItem(historyCutoffKey({ userId: 'u-1' }))).toBeNull();
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        expect(localStorage.getItem(historyCutoffKey({ userId: 'u-1' }))).not.toBeNull();
        expect(chat.earlier).toBeNull();
        streams[0].handlers.onDone?.(done('answer') as never);
        streams[0].finish();
        await turn;
    });

    it('keeps the earlier conversation for a search the user already typed', async () => {
        const recent = new Date(Date.now() - 60_000).toISOString();
        getAssistantHistory.mockResolvedValue({
            data: { messages: [{ role: 'user', content: 'before', createdAt: recent }] },
            error: null,
        });
        const chat = new AssistantChat(makeHost({ hasDraft: () => true }));
        await chat.restoreHistory();
        expect(chat.messages).toEqual([]);
        expect(chat.earlier?.[0].content).toBe('before');
    });
});

describe('a turn', () => {
    it('adds the question, streams the text in frames and replaces it with the answer', async () => {
        const host = makeHost();
        const chat = new AssistantChat(host);
        const turn = chat.ask('A short film', 'typed');
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        expect(chat.waiting).toBe(true);
        expect(chat.messages.map((message) => message.role)).toEqual(['user']);
        expect(host.clearDraft).toHaveBeenCalled();
        expect(host.pinQuestion).toHaveBeenCalled();

        streams[0].handlers.onText?.('Hel');
        streams[0].handlers.onText?.('lo');
        // Deltas are buffered until the next frame.
        expect(chat.streamingText).toBe('');
        await vi.waitFor(() => expect(chat.streamingText).toBe('Hello'));
        expect(host.textShown).toHaveBeenCalled();

        streams[0].handlers.onDone?.(done('Hello there') as never);
        streams[0].finish();
        await turn;
        expect(chat.waiting).toBe(false);
        expect(chat.streamingText).toBe('');
        expect(chat.messages.at(-1)).toMatchObject({
            role: 'assistant',
            content: 'Hello there',
            streamed: true,
        });
    });

    it('keeps the question for "Try again" when the stream reports an error', async () => {
        const chat = new AssistantChat(makeHost());
        const turn = chat.ask('Anything', 'typed');
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        streams[0].handlers.onError?.({ status: 429 } as never);
        streams[0].finish();
        await turn;
        expect(chat.waiting).toBe(false);
        expect(chat.errorText).not.toBe('');
        expect(chat.lastFailed).toEqual({ text: 'Anything' });
    });

    it('offers Stop after a silent stretch, and stopping ignores what arrives later', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const host = makeHost();
        const chat = new AssistantChat(host);
        const turn = chat.ask('Slow one', 'typed');
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        expect(chat.stalled).toBe(false);
        vi.advanceTimersByTime(STALL_MS);
        expect(chat.stalled).toBe(true);
        expect(chat.announcement).not.toBe('');

        chat.stopWaiting();
        expect(chat.waiting).toBe(false);
        expect(chat.stalled).toBe(false);
        expect(host.focusInput).toHaveBeenCalled();
        streams[0].handlers.onDone?.(done('too late') as never);
        streams[0].finish();
        await turn;
        expect(chat.messages.map((message) => message.role)).toEqual(['user']);
        expect(chat.errorText).toBe('');
    });
});

describe('"New conversation" with undo', () => {
    const KEY = historyCutoffKey({ userId: 'u-1' });
    /** A conversation of one answered chip is enough: two turns on screen. */
    async function talked(host = makeHost()) {
        const chat = new AssistantChat(host);
        const turn = chat.ask('Something cosy?', 'typed');
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        streams[0].handlers.onDone?.(done('Try The Long Harbour.') as never);
        streams[0].finish();
        await turn;
        return chat;
    }

    it('clears at once, hides the talk across reloads and keeps it as earlier for the undo', async () => {
        const chat = await talked();
        expect(chat.messages).toHaveLength(2);
        const kept = chat.messages;

        chat.startOver();
        expect(chat.messages).toEqual([]);
        expect(chat.earlier).toBe(kept);
        expect(chat.undoable).toBe(true);
        expect(Number.isNaN(Date.parse(localStorage.getItem(KEY)!))).toBe(false);
    });

    it('undo brings the talk back the way "Continue earlier" does and puts the old cutoff back', async () => {
        const old = '2026-12-01T10:00:00.000Z';
        localStorage.setItem(KEY, old);
        const host = makeHost();
        const chat = await talked(host);
        chat.startOver();
        expect(localStorage.getItem(KEY)).not.toBe(old);

        await chat.undoStartOver();
        expect(chat.messages.map((message) => message.content)).toEqual([
            'Something cosy?',
            'Try The Long Harbour.',
        ]);
        expect(chat.earlier).toBeNull();
        expect(chat.undoable).toBe(false);
        expect(localStorage.getItem(KEY)).toBe(old);
        expect(host.scrollToEnd).toHaveBeenCalled();
    });

    it('undo removes a cutoff that did not exist before', async () => {
        const chat = await talked();
        chat.startOver();
        await chat.undoStartOver();
        expect(localStorage.getItem(KEY)).toBeNull();
    });

    it('offers the undo for six seconds, then the talk is gone', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const chat = await talked();
        chat.startOver();
        vi.advanceTimersByTime(UNDO_MS - 1);
        expect(chat.undoable).toBe(true);
        vi.advanceTimersByTime(1);
        expect(chat.undoable).toBe(false);
        expect(chat.earlier).toBeNull();
        await chat.undoStartOver();
        expect(chat.messages).toEqual([]);
    });

    it('the first new question ends the undo', async () => {
        const chat = await talked();
        chat.startOver();
        const turn = chat.ask('Something short?', 'typed');
        await vi.waitFor(() => expect(streams).toHaveLength(2));
        expect(chat.undoable).toBe(false);
        expect(chat.earlier).toBeNull();
        streams[1].handlers.onDone?.(done('A short film.') as never);
        streams[1].finish();
        await turn;
        expect(chat.messages.map((message) => message.content)).toEqual([
            'Something short?',
            'A short film.',
        ]);
    });

    it('stops a question that is still waiting and offers no undo for an empty panel', async () => {
        const chat = new AssistantChat(makeHost());
        const turn = chat.ask('Slow one', 'typed');
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        chat.startOver();
        expect(chat.waiting).toBe(false);
        expect(chat.messages).toEqual([]);
        void turn;
        const fresh = new AssistantChat(makeHost());
        fresh.startOver();
        expect(fresh.undoable).toBe(false);
        expect(fresh.earlier).toBeNull();
    });
});

describe('follow-ups of the final answer', () => {
    const followups = { type: 'followups', chips: ['Something shorter?'] } as const;
    const guide = { type: 'guide', items: [] } as const;

    it('keeps the follow-ups of the final answer when live blocks were shown', async () => {
        const chat = new AssistantChat(makeHost());
        const turn = chat.ask('What is on?', 'typed');
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        streams[0].handlers.onUi?.(guide as never);
        streams[0].handlers.onDone?.({ ...done('Here.'), uiBlocks: [guide, followups] } as never);
        streams[0].finish();
        await turn;
        expect(chat.messages.at(-1)?.uiBlocks).toEqual([guide, followups]);
    });

    it('does not add a follow-ups block the live blocks already have', async () => {
        const chat = new AssistantChat(makeHost());
        const turn = chat.ask('What is on?', 'typed');
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        streams[0].handlers.onUi?.(followups as never);
        streams[0].handlers.onDone?.({ ...done('Here.'), uiBlocks: [followups] } as never);
        streams[0].finish();
        await turn;
        expect(chat.messages.at(-1)?.uiBlocks).toEqual([followups]);
    });

    it('takes only the follow-ups from the final blocks, not the others again', async () => {
        const chat = new AssistantChat(makeHost());
        const turn = chat.ask('What is on?', 'typed');
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        streams[0].handlers.onUi?.(guide as never);
        streams[0].handlers.onDone?.({
            ...done('Here.'),
            uiBlocks: [{ type: 'guide', items: [{ title: 'Other' }] }, followups],
        } as never);
        streams[0].finish();
        await turn;
        expect(chat.messages.at(-1)?.uiBlocks).toEqual([guide, followups]);
    });
});

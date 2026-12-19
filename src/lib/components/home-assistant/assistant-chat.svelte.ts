// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/* eslint-disable svelte/prefer-svelte-reactivity -- message timestamps are immutable values, replaced and never mutated */

/**
 * The conversation of the homepage assistant, without any DOM: the turns on
 * screen, the streaming state machine (status line, finished tool steps,
 * frame-batched text, live cards, stall timer, abort, non-streaming fallback)
 * and the history (restore on first open, the quiet-gap decision, the
 * per-user cutoff that keeps a cleared conversation cleared across reloads).
 *
 * HomeAssistantBox owns everything the user sees and touches (the modal,
 * focus, scrolling); this class talks back to it only through `ChatHost`.
 */

import { tick } from 'svelte';
import * as m from '$lib/paraglide/messages.js';
import * as aiApi from '$lib/api/ai';
import type { AssistantUiBlock, HomeChip } from '$lib/schemas/assistant-ui.js';
import type { Message, RecommendedMovie } from '$lib/types/assistant';
import { navigateToWatch } from '$lib/stores/watch-navigation';
import {
    isSafeAssistantHref,
    toolStatusLabel,
} from '$lib/components/ai-assistant/assistant-ui-text.js';
import { gapDecision, lastMessageAt } from './conversation-gap';

/** How long "Undo" stays after "New conversation". */
export const UNDO_MS = 6000;

/** Follow-ups send at most this many earlier turns (three exchanges) unless the server says more. */
export const DEFAULT_HISTORY_TURNS = 6;
/** Mirrors the server schema's cap on one message (`message` in schemas/ai.ts); longer text would be refused. */
export const MAX_MESSAGE_LENGTH = 5000;
/** The assistant's "slow down" status. */
export const HTTP_TOO_MANY_REQUESTS = 429;
/** No frame (status, text, card) for this long: offer "Stop". */
export const STALL_MS = 8000;

/**
 * localStorage key prefix: ISO cutoff, so a conversation cleared with "New
 * conversation" stays cleared across reloads. Per user (see `historyCutoffKey`):
 * on a shared browser one person's cutoff must not hide another's talk.
 */
export const HISTORY_CUTOFF_KEY = 'assistant:historyCutoff';
/** The empty state waits this long for the history call before it shows. */
export const HISTORY_WAIT_MS = 600;
export const HISTORY_LIMIT = 50;

export type BoxMessage = Message & {
    /** Restored from the server: no entrance motion, text only. */
    restored?: boolean;
    uiBlocks?: AssistantUiBlock[];
    /** The cards were already on screen while the answer was coming. */
    blocksShownLive?: boolean;
    /** The text was on screen while it streamed: it replaces it without an entrance. */
    streamed?: boolean;
};

/** The per-user localStorage key of the history cutoff. */
export function historyCutoffKey(
    user: { userId?: string; username?: string } | null | undefined,
): string {
    return `${HISTORY_CUTOFF_KEY}:${user?.userId ?? user?.username ?? 'anonymous'}`;
}

/** A finished step reads "Checking your lists ✓": the ellipsis gives way to the tick. */
export function finishedLabel(label: string): string {
    return label.replace(/[….]+$/u, '').trimEnd();
}

/**
 * The titles an answer can link to: the ones the server recommended, or
 * the cards shown with it (while streaming, the cards that arrived so far).
 */
export function answerMovies(
    recommended: readonly RecommendedMovie[] | undefined,
    blocks: readonly AssistantUiBlock[] | undefined,
): RecommendedMovie[] {
    if (recommended && recommended.length > 0) return [...recommended];
    return (blocks ?? []).flatMap((block) => (block.type === 'cards' ? block.items : []));
}

/** What the conversation needs from the component that shows it. */
export interface ChatHost {
    /** The history cutoff key of the signed-in user. */
    cutoffKey(): string;
    /** The input holds text (a search from `?q=`, the hero button, ⌘F or the slot). */
    hasDraft(): boolean;
    isOpen(): boolean;
    closePanel(): void;
    clearDraft(): void;
    /** A turn started: its question moves to the top of the panel. */
    pinQuestion(): void;
    /** Cards, text or a status arrived and changed the turn's height. */
    layoutChanged(): void;
    /** Streamed text became visible: keep its newest line in view. */
    textShown(): void;
    /** A restored conversation is shown: scroll to its end. */
    scrollToEnd(): void;
    focusInput(): void;
    /** `data.historyTurns`: how many earlier turns a follow-up sends. */
    historyTurns(): number | undefined;
}

export class AssistantChat {
    messages = $state<BoxMessage[]>([]);
    /**
     * A conversation set aside when the modal opened again (see conversation-gap.ts):
     * "Continue earlier conversation" brings it back. Null when there is none
     * or it is older than a day.
     */
    earlier = $state<BoxMessage[] | null>(null);
    waiting = $state(false);
    /** '' while thinking; a tool line while a tool runs. */
    statusLine = $state('');
    /** Tool steps of this answer that have finished, oldest first. */
    doneSteps = $state<string[]>([]);
    streamingText = $state('');
    liveBlocks = $state<AssistantUiBlock[]>([]);
    errorText = $state('');
    /** The question to resend when the error line's "Try again" is clicked. */
    lastFailed = $state<{ text: string } | null>(null);
    /** False while the history call runs: the empty state must not flash first. */
    emptyReady = $state(true);
    /** No frame for STALL_MS: the answer is slow, and the user may stop waiting. */
    stalled = $state(false);
    /** Read out by a screen reader through one persistent live region. */
    announcement = $state('');
    /** "New conversation" was just clicked: Undo is offered for a few seconds. */
    undoable = $state(false);

    /**
     * Set when an open started a fresh conversation. The first question
     * then sets the history cutoff, so a reload shows only the new one.
     */
    private freshStart = false;
    /** The history is asked for once per page session, on the first open. */
    private historyRequested = false;
    /** The history call in flight (or done): a first question waits for it, bounded. */
    private historyLoad: Promise<void> | null = null;
    private stallTimer: ReturnType<typeof setTimeout> | undefined;
    private undoTimer: ReturnType<typeof setTimeout> | undefined;
    /** The history cutoff before "New conversation", put back by its undo. */
    private cutoffBefore: string | null = null;
    /** Text deltas wait here for the next animation frame (see queueText). */
    private pendingText = '';
    private flushFrame = 0;
    private abortController: AbortController | null = null;
    private readonly host: ChatHost;

    constructor(host: ChatHost) {
        this.host = host;
    }

    // ── History ──────────────────────────────────────────────────────────────

    /** The first open with an empty conversation asks the server for the last turns. */
    loadHistoryOnFirstOpen(): void {
        if (!this.historyRequested && this.messages.length === 0 && !this.waiting) {
            this.historyRequested = true;
            this.historyLoad = this.restoreHistory();
        }
    }

    /**
     * Put the last turns of the stored conversation on screen, text only and
     * without entrance motion, scrolled to its end (a restored conversation is
     * not a new turn: nothing is pinned). A failure is silent: the empty state
     * shows. If the user already asked something, the history is dropped. If
     * they already typed (a search from `?q=`, the hero button, ⌘F or the
     * slot), the search keeps the panel: the earlier talk waits behind
     * "Continue earlier conversation" and their first question starts fresh.
     * Never rejects.
     */
    async restoreHistory(): Promise<void> {
        this.emptyReady = false;
        const timer = setTimeout(() => (this.emptyReady = true), HISTORY_WAIT_MS);
        try {
            let cutoff: string | null = null;
            try {
                cutoff = localStorage.getItem(this.host.cutoffKey());
            } catch {
                /* localStorage may be unavailable: restore everything */
            }
            const { data: history, error } = await aiApi.getAssistantHistory(
                HISTORY_LIMIT,
                cutoff ?? undefined,
            );
            if (error || !history?.messages?.length || this.messages.length > 0 || this.waiting)
                return;
            const restored: BoxMessage[] = history.messages.map((message) => ({
                role: message.role,
                content: message.content,
                timestamp: new Date(message.createdAt),
                recommendedMovies: [],
                restored: true,
            }));
            if (this.host.hasDraft()) {
                const decision = gapDecision(lastMessageAt(restored), Date.now());
                this.earlier = decision === 'fresh' ? null : restored;
                this.freshStart = true;
                return;
            }
            this.messages = this.setAsideIfQuiet(restored);
            await tick();
            this.host.scrollToEnd();
        } catch {
            /* non-fatal: the empty state shows */
        } finally {
            clearTimeout(timer);
            this.emptyReady = true;
        }
    }

    /**
     * A first question or answered chip waits (at most HISTORY_WAIT_MS) for the
     * history call the open started, so the quiet-gap decision runs before the
     * turn instead of the old talk landing above it later.
     */
    async awaitHistory(): Promise<void> {
        if (!this.historyLoad) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
            this.historyLoad,
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, HISTORY_WAIT_MS);
            }),
        ]);
        clearTimeout(timer);
    }

    /** The first turn after a fresh open starts the new conversation for good. */
    applyFreshStart(): void {
        if (!this.freshStart) return;
        this.freshStart = false;
        this.earlier = null;
        this.endUndo();
        this.setHistoryCutoff();
    }

    /** Hide what came before from the history call, across reloads. Nothing is deleted. */
    setHistoryCutoff(): void {
        try {
            localStorage.setItem(this.host.cutoffKey(), new Date().toISOString());
        } catch {
            /* localStorage may be unavailable (private mode / quota): non-fatal */
        }
    }

    /**
     * On every open the conversation is set aside (kept for "Continue
     * earlier conversation" for a day) and an empty one is returned; else the
     * list as it was.
     */
    setAsideIfQuiet(list: BoxMessage[]): BoxMessage[] {
        const decision = gapDecision(lastMessageAt(list), Date.now());
        if (decision === 'continue') return list;
        this.earlier = decision === 'fresh-resumable' ? list : null;
        this.freshStart = true;
        return [];
    }

    async continueEarlier(): Promise<void> {
        if (!this.earlier || this.waiting) return;
        this.messages = this.earlier;
        this.earlier = null;
        this.freshStart = false;
        this.endUndo();
        await tick();
        this.host.scrollToEnd();
        this.host.focusInput();
    }

    /** The conversation on screen goes (the quiet-gap state is the caller's to reset). */
    clearConversation(): void {
        this.messages = [];
        this.liveBlocks = [];
        this.errorText = '';
        this.lastFailed = null;
    }

    /**
     * "New conversation": no confirmation. The conversation is cleared and kept
     * as `earlier` for {@link UNDO_MS}: `undoStartOver` brings it back the way
     * "Continue earlier conversation" does. Then it is gone (the history cutoff
     * keeps it hidden across reloads either way).
     */
    startOver(): void {
        // A question still waiting for its answer is dropped with the conversation.
        this.stopWaiting();
        const cleared = this.messages;
        this.cutoffBefore = this.readCutoff();
        this.clearConversation();
        this.setHistoryCutoff();
        this.endUndo();
        if (cleared.length === 0) {
            this.earlier = null;
            this.freshStart = false;
            return;
        }
        // The first new turn is a fresh start: it also ends the undo.
        this.earlier = cleared;
        this.freshStart = true;
        this.undoable = true;
        this.undoTimer = setTimeout(() => {
            if (this.earlier === cleared) this.earlier = null;
            this.endUndo();
        }, UNDO_MS);
    }

    /** Undo of {@link startOver}: the cleared conversation and its history come back. */
    async undoStartOver(): Promise<void> {
        if (!this.undoable || this.waiting) return;
        this.endUndo();
        try {
            const key = this.host.cutoffKey();
            if (this.cutoffBefore) localStorage.setItem(key, this.cutoffBefore);
            else localStorage.removeItem(key);
        } catch {
            /* localStorage may be unavailable: the conversation still comes back on screen */
        }
        await this.continueEarlier();
    }

    private endUndo(): void {
        clearTimeout(this.undoTimer);
        this.undoTimer = undefined;
        this.undoable = false;
    }

    private readCutoff(): string | null {
        try {
            return localStorage.getItem(this.host.cutoffKey());
        } catch {
            return null;
        }
    }

    // ── Turns ────────────────────────────────────────────────────────────────

    /** The current step is done: keep it as a checked item. */
    private finishCurrentStep(): void {
        const label = this.statusLine;
        this.statusLine = '';
        if (label && !this.doneSteps.includes(label)) this.doneSteps = [...this.doneSteps, label];
    }

    private clearSteps(): void {
        this.statusLine = '';
        this.doneSteps = [];
    }

    private handleBlock(block: AssistantUiBlock): void {
        // Asked for directly ("play X"): the server marks it `auto`, and only
        // a link to the player is ever followed.
        // The user may have closed the modal while the model was still working:
        // then nothing navigates (the card stays in the answer to click).
        if (
            this.host.isOpen() &&
            block.type === 'client_action' &&
            block.action === 'play' &&
            block.auto &&
            isSafeAssistantHref('play', block.href)
        ) {
            this.host.closePanel();
            // navigateToWatch remembers this page as the place to return to.
            void navigateToWatch(decodeURIComponent(block.href.slice('/watch/'.length)));
            return;
        }
        this.liveBlocks = [...this.liveBlocks, block];
        this.host.layoutChanged();
    }

    /** The answer is complete: it takes the streamed one's place in one update. */
    private finishAnswer(done: {
        response: string;
        recommendedMovies?: RecommendedMovie[];
        uiBlocks?: AssistantUiBlock[];
    }): void {
        // Blocks were rendered as they arrived; a non-streaming answer
        // delivers them here instead.
        const liveShown = this.liveBlocks.length > 0;
        // Live blocks win (they are already on screen), but the server's follow-ups
        // come with the final answer: keep any the live blocks do not have.
        const liveKeys = new Set(this.liveBlocks.map((block) => JSON.stringify(block)));
        const lateFollowups = liveShown
            ? (done.uiBlocks ?? []).filter(
                  (block) => block.type === 'followups' && !liveKeys.has(JSON.stringify(block)),
              )
            : [];
        const blocks = liveShown ? [...this.liveBlocks, ...lateFollowups] : (done.uiBlocks ?? []);
        if (this.liveBlocks.length === 0) {
            for (const block of done.uiBlocks ?? []) this.handleBlock(block);
        }
        const hasCards = blocks.some((block) => block.type === 'cards');
        const movies = done.recommendedMovies ?? [];
        this.messages = [
            ...this.messages,
            {
                role: 'assistant',
                content: done.response,
                timestamp: new Date(),
                recommendedMovies: movies,
                blocksShownLive: liveShown,
                streamed: this.streamingText.length > 0,
                uiBlocks:
                    hasCards || movies.length === 0
                        ? blocks
                        : [{ type: 'cards', layout: 'carousel', items: movies }, ...blocks],
            },
        ];
        this.waiting = false;
        this.streamingText = '';
        this.liveBlocks = [];
        this.stopStallTimer();
        this.announcement = m.home_assistant_answer_ready();
    }

    /** A failed send: say so, and keep the question for "Try again". */
    private failSend(question: string, message: string): void {
        this.errorText = message;
        this.lastFailed = { text: question };
    }

    /**
     * One-time fallback to the non-streaming endpoint (proxies without SSE).
     * Only reached when the stream failed with a network-ish error BEFORE any
     * frame arrived.
     */
    private async sendNonStreaming(
        question: string,
        history: Array<{ role: 'user' | 'assistant'; content: string }>,
        origin: aiApi.AssistantTurnOrigin,
    ): Promise<void> {
        try {
            const { data: answer, error } = await aiApi.sendAssistantMessage(question, history, {
                ui: true,
                origin,
                surface: 'home',
            });
            if (error || !answer) throw new Error(String(error ?? 'No answer'));
            this.finishAnswer(answer);
        } catch {
            this.failSend(question, m.home_assistant_error());
        }
    }

    /** Nothing arrived for a while: the stall timer starts over. */
    private noteFrame(): void {
        clearTimeout(this.stallTimer);
        this.stalled = false;
        this.stallTimer = setTimeout(() => {
            this.stalled = true;
            this.announcement = m.home_assistant_stalled();
        }, STALL_MS);
    }

    private stopStallTimer(): void {
        clearTimeout(this.stallTimer);
        this.stallTimer = undefined;
        this.stalled = false;
    }

    /** Streamed text becomes visible: once per animation frame, in order. */
    private flushText(): void {
        if (this.flushFrame) {
            cancelAnimationFrame(this.flushFrame);
            this.flushFrame = 0;
        }
        if (!this.pendingText) return;
        const text = this.pendingText;
        this.pendingText = '';
        // The answer is coming: the search is over.
        this.clearSteps();
        this.streamingText += text;
        this.host.textShown();
    }

    /**
     * Deltas arrive faster than frames: buffer them and render (and re-render
     * the growing paragraph, and follow it) once per frame. Everything else
     * that arrives flushes first, so the order is kept.
     */
    private queueText(delta: string): void {
        this.pendingText += delta;
        if (this.flushFrame) return;
        if (typeof requestAnimationFrame !== 'function') {
            this.flushText();
            return;
        }
        this.flushFrame = requestAnimationFrame(() => {
            this.flushFrame = 0;
            this.flushText();
        });
    }

    private dropPendingText(): void {
        if (this.flushFrame) cancelAnimationFrame(this.flushFrame);
        this.flushFrame = 0;
        this.pendingText = '';
    }

    /** Nothing is waiting any more: back to the idle input. */
    private endWaiting(): void {
        this.dropPendingText();
        this.stopStallTimer();
        this.waiting = false;
        this.clearSteps();
        this.streamingText = '';
        this.liveBlocks = [];
        this.host.layoutChanged();
    }

    /**
     * "Stop" (and "New conversation") while an answer is on its way: the
     * request is aborted, whatever still arrives is ignored, and no error shows.
     */
    stopWaiting(): void {
        const controller = this.abortController;
        if (!controller) return;
        this.abortController = null;
        controller.abort();
        this.endWaiting();
        this.host.focusInput();
    }

    /** The page is going away: abort what is in flight and drop what is buffered. */
    dispose(): void {
        this.abortController?.abort();
        this.dropPendingText();
        clearTimeout(this.stallTimer);
        clearTimeout(this.undoTimer);
    }

    /**
     * One question, from the history wait to the end of the stream. The caller
     * has checked the text and opened the panel.
     *
     * @param origin `typed` for what the user wrote in the input; `chip` for a
     *   suggestion or follow-up button, a link's `?q=` or a retry. A chip's
     *   text may have been written by a model (or a link), so the server lets
     *   a chip turn change nothing without a confirmation card.
     * @param retry the question is already on screen (its send failed): do
     *   not add it again.
     */
    async ask(question: string, origin: aiApi.AssistantTurnOrigin, retry = false): Promise<void> {
        await this.awaitHistory();
        // Another turn started while the history was awaited.
        if (this.waiting) return;
        this.applyFreshStart();
        const retrying = retry && this.messages.at(-1)?.role === 'user';
        const history = aiApi.assistantHistoryToSend(
            retrying ? this.messages.slice(0, -1) : this.messages,
            this.host.historyTurns() ?? DEFAULT_HISTORY_TURNS,
        );
        if (!retrying) {
            this.messages = [
                ...this.messages,
                { role: 'user', content: question, timestamp: new Date() },
            ];
        }
        this.host.clearDraft();
        this.errorText = '';
        this.lastFailed = null;
        this.announcement = '';
        this.waiting = true;
        this.clearSteps();
        this.streamingText = '';
        this.liveBlocks = [];
        this.host.pinQuestion();

        const controller = new AbortController();
        this.abortController = controller;
        // Stopped, replaced or unmounted: whatever still arrives is ignored.
        const current = (): boolean => !controller.signal.aborted;
        this.noteFrame();
        let finished = false;
        // Any status, text or card means the stream works: a later failure is
        // then not worth a non-streaming retry.
        let sawFrame = false;
        try {
            await aiApi.sendAssistantMessageStream(
                { message: question, history, ui: true, origin, surface: 'home' },
                {
                    onStatus: (status) => {
                        if (!current()) return;
                        sawFrame = true;
                        this.noteFrame();
                        this.flushText();
                        if (status.phase === 'tool') {
                            const label = toolStatusLabel(status.tool ?? '');
                            if (label !== this.statusLine) this.finishCurrentStep();
                            this.statusLine = label;
                        } else {
                            // A new model round: earlier text was a preamble.
                            this.finishCurrentStep();
                            this.streamingText = '';
                        }
                    },
                    onText: (delta) => {
                        if (!current()) return;
                        sawFrame = true;
                        this.noteFrame();
                        this.queueText(delta);
                    },
                    onUi: (block) => {
                        if (!current()) return;
                        sawFrame = true;
                        this.noteFrame();
                        this.flushText();
                        this.handleBlock(block);
                    },
                    onDone: (done) => {
                        if (!current()) return;
                        this.flushText();
                        finished = true;
                        this.finishAnswer(done);
                    },
                    onError: (err) => {
                        if (!current()) return;
                        this.dropPendingText();
                        this.stopStallTimer();
                        finished = true;
                        this.failSend(
                            question,
                            err.status === HTTP_TOO_MANY_REQUESTS
                                ? m.home_assistant_error_too_fast()
                                : m.home_assistant_error(),
                        );
                    },
                },
                controller.signal,
            );
            if (!finished && current()) this.failSend(question, m.home_assistant_error());
        } catch (err) {
            const aborted = !current() || (err instanceof Error && err.name === 'AbortError');
            if (!aborted) {
                if (sawFrame) this.failSend(question, m.home_assistant_error());
                else await this.sendNonStreaming(question, history, origin);
            }
        } finally {
            // A stop or a newer turn already cleaned up and owns the state now.
            if (this.abortController === controller) {
                this.abortController = null;
                this.endWaiting();
            }
        }
    }

    /**
     * A chip the server already answered: show its text as the user's message
     * and its answer with the card as the reply. No request is made, so there
     * is nothing to wait for; the turns count as history for a follow-up.
     */
    async showResolved(chip: Extract<HomeChip, { kind: 'resolved' }>): Promise<void> {
        await this.awaitHistory();
        if (this.waiting) return;
        this.applyFreshStart();
        const now = new Date();
        this.messages = [
            ...this.messages,
            { role: 'user', content: chip.text, timestamp: now },
            { role: 'assistant', content: chip.answer, timestamp: now, uiBlocks: chip.ui },
        ];
        this.errorText = '';
        this.host.pinQuestion();
    }
}

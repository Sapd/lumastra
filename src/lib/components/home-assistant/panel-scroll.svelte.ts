// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The scroll behaviour of the assistant's panel: a new turn pins its question
 * to the top and the answer grows below it (the spacer gives it room), a long
 * streaming answer is followed unless the reader scrolled, a restored
 * conversation scrolls to its end.
 *
 * Create it while the component initialises: the constructor registers the
 * wheel / touch listeners that tell "the reader took over".
 */

import { tick } from 'svelte';

export interface PanelScrollInputs {
    reducedMotion(): boolean;
    waiting(): boolean;
}

export class PanelScroll {
    scrollEl = $state<HTMLElement | null>(null);
    /** Empty room under the latest turn, so its question can sit at the top. */
    spacerHeight = $state(0);
    spacerEl = $state<HTMLElement>();
    /** The reader scrolled since the question was pinned: stop following the text. */
    private readerScrolled = false;
    /** A turn of this session is pinned: the spacer gives it room. A restored conversation has none. */
    private pinned = false;
    private readonly inputs: PanelScrollInputs;

    constructor(inputs: PanelScrollInputs) {
        this.inputs = inputs;

        // Wheel or touch scrolling while an answer streams means the reader took over.
        $effect(() => {
            const el = this.scrollEl;
            if (!el) return;
            el.addEventListener('wheel', this.noteReaderScroll, { passive: true });
            el.addEventListener('touchmove', this.noteReaderScroll, { passive: true });
            return () => {
                el.removeEventListener('wheel', this.noteReaderScroll);
                el.removeEventListener('touchmove', this.noteReaderScroll);
            };
        });
    }

    private noteReaderScroll = (): void => {
        if (this.inputs.waiting()) this.readerScrolled = true;
    };

    /** The conversation is gone: nothing is pinned, no room is kept. */
    reset(): void {
        this.pinned = false;
        this.spacerHeight = 0;
    }

    scrollToEnd(): void {
        if (this.scrollEl) this.scrollEl.scrollTop = this.scrollEl.scrollHeight;
    }

    private latestQuestion(): HTMLElement | null {
        const all = this.scrollEl?.querySelectorAll<HTMLElement>('.box-question');
        return all && all.length > 0 ? all[all.length - 1] : null;
    }

    /**
     * Room under the latest turn: enough that its question can sit at the top
     * of the panel while the answer grows below it, and none once the answer
     * fills the panel. The spacer's own top does not depend on its height.
     */
    updateSpacer = (): void => {
        const question = this.latestQuestion();
        if (!this.pinned || !this.scrollEl || !this.spacerEl || !question) {
            this.spacerHeight = 0;
            return;
        }
        const turnHeight = this.spacerEl.offsetTop - question.offsetTop;
        this.spacerHeight = Math.max(0, this.scrollEl.clientHeight - turnHeight - 12);
    };

    /**
     * A new turn: its question moves to the top of the panel and the answer
     * grows down from there, so nothing has to scroll while it is read.
     */
    pinLatestQuestion(): void {
        this.readerScrolled = false;
        this.pinned = true;
        void tick().then(() => {
            this.updateSpacer();
            const question = this.latestQuestion();
            if (!this.scrollEl || !question) return;
            this.scrollEl.scrollTo({
                top: Math.max(0, question.offsetTop - 8),
                behavior: this.inputs.reducedMotion() ? 'auto' : 'smooth',
            });
        });
    }

    /**
     * Keep the newest line of a long answer in view while it streams, unless
     * the reader scrolled. Cards below the text are never scrolled to.
     */
    followText(): void {
        if (this.readerScrolled) return;
        void tick().then(() => {
            this.updateSpacer();
            const scrollEl = this.scrollEl;
            const text = scrollEl?.querySelector<HTMLElement>('[data-streaming-answer]');
            if (!scrollEl || !text) return;
            const bottom = text.offsetTop + text.offsetHeight;
            const visibleBottom = scrollEl.scrollTop + scrollEl.clientHeight;
            if (bottom > visibleBottom - 16)
                scrollEl.scrollTop = bottom - scrollEl.clientHeight + 24;
        });
    }
}

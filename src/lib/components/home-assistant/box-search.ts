// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The homepage box as a search field: what it does while the user types,
 * before they press Enter (spec 2026-12-16, Part C).
 *
 * - Library results show at once, from the ⌘F search endpoint (no model).
 * - After a pause, `shouldAutoAsk` decides whether a short AI answer is worth
 *   it: not for a bare title the results already show.
 * - `instantQuestions` offers questions about the top result, with no model.
 * - `QuickAnswerCache` keeps answers for a few minutes, so typing the same
 *   text again (or deleting back to it) costs nothing.
 */

import * as m from '$lib/paraglide/messages.js';
import type { SearchResultItem } from '$lib/api/content';
import type { RecommendedMovie } from '$lib/types/assistant';

/** Results appear this long after the last keystroke. */
export const SEARCH_DEBOUNCE_MS = 150;
/** The quick AI answer starts after this pause. */
export const QUICK_PAUSE_MS = 1000;
/**
 * The pause after a quick pass was thrown away mid-answer (the user went on
 * typing): someone who hesitates while typing a sentence should not pay for
 * an answer at every hesitation.
 */
export const QUICK_PAUSE_AFTER_ABORT_MS = 2000;
/**
 * Quick passes per minute. They count against the same per-user request limit
 * as real questions (10 a minute by default), so most of it stays for Enter.
 */
export const QUICK_PASSES_PER_MINUTE = 3;
/** Results shown in the box; the ⌘F overlay has the rest. */
export const SEARCH_RESULT_LIMIT = 8;
/** Guide entries shown in the box. */
export const PROGRAM_RESULT_LIMIT = 4;
/** Below this the box does not search at all (the endpoint answers empty). */
export const MIN_SEARCH_LENGTH = 2;
/** Below this no quick answer starts: "st" is a title being typed. */
export const MIN_QUICK_LENGTH = 4;
export const QUICK_CACHE_TTL_MS = 5 * 60 * 1000;
const QUICK_CACHE_MAX = 30;

/**
 * Words that make a text a question rather than a title, German and English.
 * Matched as whole words at the start of the text, or anywhere for the few
 * that never appear in titles.
 */
const LEADING_QUESTION_WORDS = new Set([
    'wer',
    'wie',
    'was',
    'wann',
    'wo',
    'woher',
    'wohin',
    'welche',
    'welcher',
    'welches',
    'welchen',
    'warum',
    'wieso',
    'weshalb',
    'gibt',
    'läuft',
    'kann',
    'kannst',
    'zeig',
    'zeige',
    'hab',
    'habe',
    'haben',
    'ist',
    'sind',
    'who',
    'what',
    'when',
    'where',
    'which',
    'why',
    'how',
    'is',
    'are',
    'do',
    'does',
    'did',
    'can',
    'could',
    'should',
    'something',
    'etwas',
]);

function normalize(text: string): string {
    return text.trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

function words(text: string): string[] {
    return normalize(text)
        .split(' ')
        .filter((word) => word.length > 0);
}

/** The text reads as a question or a request, not a title. */
export function looksLikeQuestion(text: string): boolean {
    if (text.includes('?')) return true;
    const first = words(text)[0]?.replace(/[^\p{L}]/gu, '');
    return first !== undefined && LEADING_QUESTION_WORDS.has(first);
}

/**
 * A result whose title is what the user typed, or (for one or two words)
 * starts with it: they are typing that title, and the list already answers.
 */
export function hasTitleMatch(text: string, results: readonly SearchResultItem[]): boolean {
    const query = normalize(text);
    const short = words(text).length <= 2;
    return results.some((item) => {
        for (const title of [item.title, item.matchedTitle]) {
            if (!title) continue;
            const candidate = normalize(title);
            if (candidate === query) return true;
            if (short && candidate.startsWith(query)) return true;
        }
        return false;
    });
}

/**
 * Whether the pause after typing should start the quick AI answer: three or
 * more words, a question, or nothing in the library that matches the title.
 * Results still loading count as no match only once they arrive (`results`
 * is null until then), so a title is not sent to the model by a slow search.
 */
export function shouldAutoAsk(text: string, results: readonly SearchResultItem[] | null): boolean {
    const query = text.trim();
    if (query.length < MIN_QUICK_LENGTH) return false;
    if (words(query).length >= 3 || looksLikeQuestion(query)) return true;
    if (results === null) return false;
    return !hasTitleMatch(query, results);
}

/**
 * Questions about the top result, answered by the full assistant when
 * clicked. No model writes these: they come from the result's type.
 */
export function instantQuestions(results: readonly SearchResultItem[]): string[] {
    const top = results.find(
        (item) => item.type === 'movie' || item.type === 'series' || item.type === 'tvchannel',
    );
    if (!top) return [];
    const title = top.title;
    switch (top.type) {
        case 'series':
            return [
                m.home_search_q_where({ title }),
                m.home_search_q_unseen({ title }),
                m.home_search_q_similar({ title }),
            ];
        case 'movie':
            return [m.home_search_q_cast({ title }), m.home_search_q_similar({ title })];
        case 'tvchannel':
            return [m.home_search_q_tonight({ title })];
        default:
            return [];
    }
}

export interface QuickAnswer {
    readonly text: string;
    readonly recommendedMovies: readonly RecommendedMovie[];
}

/** The quick answer above the results: none, on its way, or there. */
export type QuickState =
    | { readonly status: 'idle' }
    | { readonly status: 'loading'; readonly partial: string }
    | { readonly status: 'done'; readonly answer: QuickAnswer };

/** Recent quick answers by text, so the same text never asks twice in a few minutes. */
export class QuickAnswerCache {
    readonly #entries = new Map<string, { answer: QuickAnswer; at: number }>();
    readonly #now: () => number;

    constructor(now: () => number = Date.now) {
        this.#now = now;
    }

    get(text: string): QuickAnswer | undefined {
        const key = normalize(text);
        const entry = this.#entries.get(key);
        if (!entry) return undefined;
        if (this.#now() - entry.at > QUICK_CACHE_TTL_MS) {
            this.#entries.delete(key);
            return undefined;
        }
        return entry.answer;
    }

    set(text: string, answer: QuickAnswer): void {
        const key = normalize(text);
        this.#entries.delete(key);
        this.#entries.set(key, { answer, at: this.#now() });
        while (this.#entries.size > QUICK_CACHE_MAX) {
            const oldest = this.#entries.keys().next().value;
            if (oldest === undefined) break;
            this.#entries.delete(oldest);
        }
    }
}

/** At most {@link QUICK_PASSES_PER_MINUTE} quick passes in any minute. */
export class QuickPassBudget {
    #starts: number[] = [];
    readonly #now: () => number;

    constructor(now: () => number = Date.now) {
        this.#now = now;
    }

    /** Take one pass from the budget; false when the minute's passes are used up. */
    take(): boolean {
        const now = this.#now();
        this.#starts = this.#starts.filter((at) => now - at < 60_000);
        if (this.#starts.length >= QUICK_PASSES_PER_MINUTE) return false;
        this.#starts.push(now);
        return true;
    }
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The homepage's suggestion chips again, under the latest answer of a
 * conversation: the model's follow-ups only cover the topic at hand, these
 * open a new one. A chip already asked in this conversation, or one saying
 * what a follow-up already says, is left out.
 *
 * @module components/home-assistant/thread-chips
 */

import type { HomeChip } from '$lib/schemas/assistant-ui.js';

/** Chips under an answer: one short row. */
export const THREAD_CHIPS_MAX = 5;

/** Lower case, no accents or punctuation: "What's new?" and "whats new" are one. */
function fold(text: string): string {
    return text
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

export interface ThreadChip {
    chip: HomeChip;
    label: string;
}

/**
 * The chips to show under the latest answer, in their homepage order.
 * `label` renders a chip in the user's language (`chipLabel`).
 */
export function threadChips(
    chips: readonly HomeChip[],
    label: (chip: HomeChip) => string,
    asked: readonly string[],
    followups: readonly string[],
    max = THREAD_CHIPS_MAX,
): ThreadChip[] {
    const taken = new Set([...asked, ...followups].map(fold).filter(Boolean));
    const out: ThreadChip[] = [];
    for (const chip of chips) {
        const text = label(chip);
        const key = fold(text);
        if (!key || taken.has(key)) continue;
        taken.add(key);
        out.push({ chip, label: text });
        if (out.length >= max) break;
    }
    return out;
}

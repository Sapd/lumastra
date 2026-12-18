// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The text of an AI-picked homepage chip: a paraglide template in the reader's
 * locale, filled with a library title when the item has one. Each item has two
 * phrasings; which one is shown is a stable function of the item, so a chip
 * does not change wording between renders.
 *
 * @module server/assistant/ai-chip-render
 */

import * as m from '$lib/paraglide/messages.js';
import { CHIP_MAX_CHARS, type AiChipItem, type AiChipMood } from './chip-validation.js';

type Title = { title: string };
type Opts = { locale: 'en' | 'de' };

const LIKE = [m.home_assistant_chip_ai_like_1, m.home_assistant_chip_ai_like_2] as const;
const CONTINUE = [
    m.home_assistant_chip_ai_continue_1,
    m.home_assistant_chip_ai_continue_2,
] as const;

const MOODS: Record<
    AiChipMood,
    readonly [(p: object, o: Opts) => string, (p: object, o: Opts) => string]
> = {
    short_film: [m.home_assistant_chip_ai_short_film_1, m.home_assistant_chip_ai_short_film_2],
    comedy: [m.home_assistant_chip_ai_comedy_1, m.home_assistant_chip_ai_comedy_2],
    action: [m.home_assistant_chip_ai_action_1, m.home_assistant_chip_ai_action_2],
    thriller: [m.home_assistant_chip_ai_thriller_1, m.home_assistant_chip_ai_thriller_2],
    fantasy: [m.home_assistant_chip_ai_fantasy_1, m.home_assistant_chip_ai_fantasy_2],
    scifi: [m.home_assistant_chip_ai_scifi_1, m.home_assistant_chip_ai_scifi_2],
    animation: [m.home_assistant_chip_ai_animation_1, m.home_assistant_chip_ai_animation_2],
    documentary: [m.home_assistant_chip_ai_documentary_1, m.home_assistant_chip_ai_documentary_2],
    whats_new: [m.home_assistant_chip_ai_whats_new_1, m.home_assistant_chip_ai_whats_new_2],
    tv_now: [m.home_assistant_chip_ai_tv_now_1, m.home_assistant_chip_ai_tv_now_2],
    long_evening: [
        m.home_assistant_chip_ai_long_evening_1,
        m.home_assistant_chip_ai_long_evening_2,
    ],
};

/** 0 or 1, the same for the same text. */
function variant(key: string): 0 | 1 {
    let h = 0;
    for (const ch of key) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
    return (h % 2) as 0 | 1;
}

/** The chip text in `locale`, or null when it would not fit a chip. */
export function renderAiChip(item: AiChipItem, locale: string | undefined): string | null {
    const opts: Opts = { locale: locale?.toLowerCase().startsWith('de') ? 'de' : 'en' };
    let text: string;
    if (item.type === 'mood') {
        text = MOODS[item.mood][variant(item.mood)]({}, opts);
    } else {
        const templates = item.type === 'like' ? LIKE : CONTINUE;
        const params: Title = { title: item.title };
        text = templates[variant(item.title)](params, opts);
    }
    return text.length <= CHIP_MAX_CHARS ? text : null;
}

/** Rendered texts of the items, distinct, in order. */
export function renderAiChips(items: readonly AiChipItem[], locale: string | undefined): string[] {
    const out: string[] = [];
    for (const item of items) {
        const text = renderAiChip(item, locale);
        if (text && !out.includes(text)) out.push(text);
    }
    return out;
}

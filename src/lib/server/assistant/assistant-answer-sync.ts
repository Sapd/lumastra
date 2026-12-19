// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Two small post-processing steps that keep an answer coherent with what the
 * client will show under it. Both are deterministic: no model call, no extra
 * prompt words.
 *
 * - `alignCountWithCards`: "Here are 8 cosy picks" above two cards. The cards
 *   are cut down to the titles the text names, so a count the model wrote
 *   before that cut no longer matches. The number is rewritten to the cards
 *   kept, or dropped when one or none are left.
 * - `deriveFollowups`: buttons about THIS answer when the model proposed none.
 *
 * @module server/assistant/assistant-answer-sync
 */

import { ASSISTANT_BACKEND_NAMES, ASSISTANT_TOOL_NAMES } from '$lib/schemas/assistant-tools.js';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
import type { AssistantUiBlock } from '$lib/schemas/assistant-ui.js';
import type { AnswerLanguage } from './assistant-language.js';
import { CHIP_MAX_CHARS, sanitizeChipPart } from './chip-validation.js';

// ── Count clause ────────────────────────────────────────────────────────────

const NUMBER_WORDS: Record<string, number> = {
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    zwei: 2,
    drei: 3,
    vier: 4,
    fünf: 5,
    fuenf: 5,
    sechs: 6,
    sieben: 7,
    acht: 8,
    neun: 9,
    zehn: 10,
    elf: 11,
    zwölf: 12,
    zwoelf: 12,
};

const NOUNS =
    'picks?|recommendations?|suggestions?|options?|ideas?|titles?|movies?|films?|shows?|series|episodes?|' +
    'tipps?|empfehlungen|vorschl(?:ä|ae)ge|titel|filme?|serien|folgen|treffer|passende[nr]?|auswahl';

/**
 * "Here are 8 cosy picks", "I found eight great movies", "Hier sind 8 passende
 * Filme". Anchored on a verb of presenting so that "3 episodes are left in
 * season 2" or "a 5 star movie" are never touched.
 */
const COUNT_CLAUSE = new RegExp(
    String.raw`(\b(?:here\s+are|here\s+come|here\s+is|i\s+found|i['’]ve\s+found|i\s+picked|i['’]ve\s+picked|i\s+have|my\s+top|` +
        String.raw`hier\s+sind|hier\s+kommen|ich\s+habe|ich\s+hab|ich\s+empfehle|meine|dies\s+sind|das\s+sind)\s+(?:(?:the|my|these|diese|die)\s+)?)` +
        String.raw`(\d{1,2}|${Object.keys(NUMBER_WORDS).join('|')})` +
        String.raw`((?:\s+[\p{L}-]+){0,2}?\s+(?:${NOUNS})(?![\p{L}]))`,
    'giu',
);

/** Lines that look like list items: a count above a real list of that length is right. */
function listItemCount(text: string): number {
    return text.split('\n').filter((line) => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(line)).length;
}

/**
 * `text` with a "N picks" count that claims more than `cardCount` cards
 * rewritten (two or more cards left) or dropped (one or none). Text that lists
 * as many items as it claims is left alone, as is a count at or below the cards.
 */
export function alignCountWithCards(text: string, cardCount: number): string {
    const listed = listItemCount(text);
    return text.replace(COUNT_CLAUSE, (whole, lead: string, num: string, rest: string) => {
        const claimed = /^\d+$/.test(num) ? Number(num) : (NUMBER_WORDS[num.toLowerCase()] ?? 0);
        if (claimed <= cardCount || claimed <= 1) return whole;
        if (listed >= claimed) return whole;
        if (cardCount >= 2) return `${lead}${cardCount}${rest}`;
        // One card or none: no count, the plural noun stays ("Here are cosy picks").
        return `${lead}${rest.replace(/^\s+/, '')}`;
    });
}

// ── Follow-ups ──────────────────────────────────────────────────────────────

const TEXTS = {
    en: {
        shorter: 'Shorter ones',
        lighter: 'Something lighter',
        animated: 'Something animated',
        play: (title: string) => `Play ${title}`,
        moreLike: (title: string) => `More like ${title}`,
        whereWasI: 'Where was I?',
        nextEpisode: 'Next episode',
        nextWeek: 'Remind me what’s new next week',
    },
    de: {
        shorter: 'Kürzere bitte',
        lighter: 'Etwas Leichteres',
        animated: 'Etwas Animiertes',
        play: (title: string) => `${title} abspielen`,
        moreLike: (title: string) => `Mehr wie ${title}`,
        whereWasI: 'Wo war ich?',
        nextEpisode: 'Nächste Folge',
        nextWeek: 'Was kommt nächste Woche?',
    },
} as const;

const ANIMATION = /anim(?:ation|ated|iert)/i;

export type AnswerKind = 'recommendations' | 'series' | 'calendar' | 'other';

export function answerKind(
    cards: readonly RecommendedMovie[],
    toolNames: readonly string[],
): AnswerKind {
    if (toolNames.includes(ASSISTANT_BACKEND_NAMES.GET_UPCOMING_RELEASES)) return 'calendar';
    if (
        toolNames.includes(ASSISTANT_TOOL_NAMES.SERIES_PROGRESS) ||
        toolNames.includes(ASSISTANT_BACKEND_NAMES.GET_SERIES_EPISODES) ||
        cards.some((card) => card.episode)
    ) {
        return 'series';
    }
    return cards.length > 0 ? 'recommendations' : 'other';
}

/**
 * Chips about the answer, in the user's language, at most `max`. Titles are
 * the library's own and only pass the structural check; a title that does not
 * fit a chip drops that chip, never the rest.
 */
export function deriveFollowups(args: {
    language: AnswerLanguage;
    cards: readonly RecommendedMovie[];
    toolNames: readonly string[];
    /** What this conversation already asked, so a chip is not offered twice. */
    asked?: readonly string[];
    max?: number;
}): string[] {
    const t = TEXTS[args.language];
    const kind = answerKind(args.cards, args.toolNames);
    const first = args.cards.find((card) => !card.episode) ?? args.cards[0];
    const title = first?.episode?.seriesTitle ?? first?.title;
    const fits = (text: string): boolean => text.length <= CHIP_MAX_CHARS;
    const raw: string[] = [];
    if (kind === 'recommendations') {
        const genres = args.cards.flatMap((card) => card.genres ?? []);
        raw.push(t.shorter, genres.some((g) => ANIMATION.test(g)) ? t.lighter : t.animated);
        if (title) raw.push(t.play(title), t.moreLike(title));
    } else if (kind === 'series') {
        raw.push(t.whereWasI, t.nextEpisode);
        if (title) raw.push(t.moreLike(title));
    } else if (kind === 'calendar') {
        raw.push(t.nextWeek);
    }
    const asked = new Set((args.asked ?? []).map((text) => text.trim().toLowerCase()));
    // Templates are ours and library titles are not model text: only the
    // structural check (no markup, no link, length) applies.
    const out: string[] = [];
    for (const text of raw) {
        if (!fits(text) || asked.has(text.toLowerCase())) continue;
        const clean = sanitizeChipPart(text);
        if (clean) out.push(clean);
        if (out.length >= (args.max ?? 4)) break;
    }
    return out;
}

/**
 * `blocks` with derived follow-ups appended when the model proposed none, or
 * unchanged. Chips the model proposed (and that passed validation in the tool)
 * always win.
 */
export function withDerivedFollowups(
    blocks: AssistantUiBlock[],
    args: Parameters<typeof deriveFollowups>[0],
): AssistantUiBlock[] {
    if (blocks.some((block) => block.type === 'followups')) return blocks;
    const chips = deriveFollowups(args);
    return chips.length > 0 ? [...blocks, { type: 'followups', chips }] : blocks;
}

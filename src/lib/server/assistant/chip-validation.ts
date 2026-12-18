// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * One validator for every short suggestion the UI renders as a button:
 * homepage chips written by the model, and `suggest_followups`.
 *
 * A chip becomes the user's next message when clicked, so it must be plain
 * text: no link, no markup, no card reference and no tool name. Anything else
 * is dropped, never repaired.
 *
 * @module server/assistant/chip-validation
 */

import { ASSISTANT_BACKEND_NAMES, ASSISTANT_TOOL_NAMES } from '$lib/schemas/assistant-tools.js';
import { untrustedInline } from './assistant-tools/untrusted-text.js';
import { detectMessageLanguage, type AnswerLanguage } from './assistant-language.js';
import {
    buildEnglishWordMatcher,
    CHIP_ENGLISH_PHRASES,
    CHIP_ENGLISH_WORDS,
    ENGLISH_FUNCTION_WORDS,
} from './german-language-guard.js';

export const CHIP_MAX_CHARS = 60;

// Only snake_case names: they cannot be ordinary words. "play" and "navigate"
// are tool names too, and "Play something funny" is a perfectly good chip.
const TOOL_NAMES: readonly string[] = [
    ...Object.values(ASSISTANT_TOOL_NAMES),
    ...Object.values(ASSISTANT_BACKEND_NAMES),
].filter((name) => name.includes('_'));
const TOOL_NAME_RE = new RegExp(
    `(^|[^a-z0-9_])(${TOOL_NAMES.map((n) => n.replace(/[^a-z0-9_]/gi, '')).join('|')})([^a-z0-9_]|$)`,
    'i',
);
const LINK_RE = /https?:|www\.|:\/\/|ref:/i;
const MARKUP_RE = /[<>`[\]{}]/;

/**
 * Questions the assistant cannot answer from the library and the user's data:
 * opinions of critics or "people", streaming services, a ranking of episodes.
 */
const UNANSWERABLE_RE =
    /\b(?:critics?|reviews?|reviewers?|kritik\p{L}*|kritiker\p{L}*|rezension\p{L}*|people\s+(?:are\s+)?say(?:ing)?|what\s+(?:do\s+)?people\s+(?:think|say)|was\s+sagen\s+(?:die\s+)?(?:leute|andere)|streaming|streamt|stream(?:s|en)?\s+(?:gerade|now)|netflix|disney\+?|prime\s+video|hulu|apple\s+tv\+|best\s+episode|beste[rn]?\s+(?:folge|episode)|box\s+office|trivia|behind\s+the\s+scenes)\b/iu;

/** The assistant knows no place: "near me", "in meiner Nähe" is a question it cannot answer. */
const LOCATION_RE =
    /\b(?:near\s+(?:me|us|here)|nearby|around\s+here|close\s+to\s+(?:me|here)|in\s+(?:meiner|unserer|der)\s+(?:n(?:ä|ae)he|umgebung)|in\s+der\s+n(?:ä|ae)he|hier\s+in\s+der\s+n(?:ä|ae)he|bei\s+mir\s+(?:in\s+der\s+n(?:ä|ae)he|um\s+die\s+ecke)|um\s+die\s+ecke)(?![\p{L}\p{N}])/iu;

/** Umlauts written as ae/oe/ue in a word where the real letter belongs. */
const UMLAUT_SPELLING_RE =
    /\b(?:aehnlich\p{L}*|fuer|ueber\p{L}*|gemuetlich\p{L}*|koenn\p{L}*|moecht\p{L}*|waehl\p{L}*|spaet\p{L}*|frueh\p{L}*|zurueck|hoer\p{L}*|schoen\p{L}*|gruess\p{L}*|naechst\p{L}*|laeuft|aelter\p{L}*|juenger|taeglich|woechentlich|ueberrasch\p{L}*|villae)\b/iu;

/** English wording that gives away an English chip in a German set. */
const ENGLISH_WORD_RE = buildEnglishWordMatcher([CHIP_ENGLISH_PHRASES], {
    boundary: 'ascii',
    ignoreCase: true,
});

/**
 * English function words that give away an English chip in German ("Etwas
 * like Spider-Man"). Lower case only: a capitalised word is part of a title
 * ("Wo war ich bei The Long Harbour?").
 */
const ENGLISH_CHIP_WORD_RE = buildEnglishWordMatcher([ENGLISH_FUNCTION_WORDS, CHIP_ENGLISH_WORDS], {
    boundary: 'letters-digits',
    ignoreCase: false,
});

/**
 * Spans where English is part of a title: anything in quotes, and the title
 * after "wie" ("Etwas wie The Lord of the Rings"), which runs over capitalised
 * words and their connectors and ends at the first other word.
 */
const TITLE_SPAN_RE =
    /[„“"«][^„“”"»]*["”“»]|\b[Ww]ie\s+(?:(?:\p{Lu}[^\s,;:!?()]*|of|the|and|a|an|in|on|at|to|for|with)\s+)*\p{Lu}[^\s,;:!?()]*/gu;

/** An English function word outside the titles of a German chip. */
const englishOutsideTitles = (text: string): boolean =>
    ENGLISH_CHIP_WORD_RE.test(text.replace(TITLE_SPAN_RE, ' '));

/** Why a chip is not allowed, or null. `language` enables the language-mix check. */
export function chipContentProblem(text: string, language?: AnswerLanguage): string | null {
    if (UNANSWERABLE_RE.test(text) || LOCATION_RE.test(text)) return 'unanswerable';
    if (UMLAUT_SPELLING_RE.test(text)) return 'umlaut-spelling';
    if (
        language === 'de' &&
        (ENGLISH_WORD_RE.test(text) ||
            englishOutsideTitles(text) ||
            detectMessageLanguage(text) === 'en')
    ) {
        return 'mixed-language';
    }
    if (language === 'en' && detectMessageLanguage(text) === 'de') return 'mixed-language';
    return null;
}

/**
 * Structural checks only (control characters, length, links, markup, tool
 * names): enough for text that is NOT written by the model, such as a library
 * title inside a built chip. The content filters (unanswerable topics, umlaut
 * spelling, language mix) must not run on such text: a series called
 * "Netflix Reviews" or "Fuer Elise" is a fine title.
 */
export function sanitizeChipPart(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    // Control characters and line breaks collapse to spaces. The length is
    // checked on the cleaned text and never cut: half a sentence is not a chip.
    const text = untrustedInline(raw, 10_000);
    if (text.length === 0 || text.length > CHIP_MAX_CHARS) return null;
    if (LINK_RE.test(text) || MARKUP_RE.test(text)) return null;
    if (TOOL_NAME_RE.test(text)) return null;
    return text;
}

/** The cleaned model-written chip, or null when it must not be shown. */
export function validateChipText(raw: unknown, language?: AnswerLanguage): string | null {
    const text = sanitizeChipPart(raw);
    if (text === null) return null;
    if (chipContentProblem(text, language) !== null) return null;
    return text;
}

/** Valid, distinct chips in their given order, at most `max`. */
export function validateChips(raw: unknown, max: number, language?: AnswerLanguage): string[] {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
        const chip = validateChipText(entry, language);
        if (!chip) continue;
        const key = chip.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(chip);
        if (out.length >= max) break;
    }
    return out;
}

// ---------------------------------------------------------------------------
// Chips picked by the model as structured items
// ---------------------------------------------------------------------------

/** Lower case, no accents or punctuation: "Hunger Games!" and "hunger games" are one name. */
export function foldName(text: string): string {
    return text
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

/** The fixed set of moods the model may pick; the wording lives in the message files. */
export const AI_CHIP_MOODS = [
    'short_film',
    'comedy',
    'action',
    'thriller',
    'fantasy',
    'scifi',
    'animation',
    'documentary',
    'whats_new',
    'tv_now',
    'long_evening',
] as const;
export type AiChipMood = (typeof AI_CHIP_MOODS)[number];

/**
 * What the model picks. The text of the chip is never the model's: it is
 * rendered from a template in the reader's locale, so one cached set serves
 * every locale and no sentence can be broken German.
 */
export type AiChipItem =
    | { type: 'like'; title: string }
    | { type: 'continue'; title: string }
    | { type: 'mood'; mood: AiChipMood };

const LIKE_MAX = 3;
const CONTINUE_MAX = 2;

export interface AiChipItemSources {
    /** Titles the user watched or rated: the only titles a `like` may name. */
    likeTitles: readonly string[];
    /** Series with episode-level progress: the only titles a `continue` may name. */
    continueTitles: readonly string[];
    liveTv: boolean;
}

/**
 * The valid items of a model answer, in order, at most `max`. Dropped, never
 * repaired:
 * - an unknown type or mood, `tv_now` without Live TV,
 * - a title that is not exactly (folded) one of the given titles of its list,
 * - a title the chip text cannot carry (control characters, links, too long),
 * - repeats; at most three `like` and two `continue`.
 * The title of a kept item is the given one, not the model's spelling.
 */
export function validateChipItems(
    raw: unknown,
    max: number,
    sources: AiChipItemSources,
): AiChipItem[] {
    if (!Array.isArray(raw)) return [];
    const canonical = (list: readonly string[]): Map<string, string> => {
        const map = new Map<string, string>();
        for (const title of list) {
            const part = sanitizeChipPart(title);
            const key = foldName(title);
            if (part && key && !map.has(key)) map.set(key, part);
        }
        return map;
    };
    const likes = canonical(sources.likeTitles);
    const continues = canonical(sources.continueTitles);
    const out: AiChipItem[] = [];
    const seen = new Set<string>();
    let likeCount = 0;
    let continueCount = 0;
    for (const entry of raw) {
        if (out.length >= max) break;
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
        const { type, title, mood } = entry as Record<string, unknown>;
        let item: AiChipItem | null = null;
        if (type === 'like' && typeof title === 'string' && likeCount < LIKE_MAX) {
            const known = likes.get(foldName(title));
            if (known) item = { type, title: known };
        } else if (
            type === 'continue' &&
            typeof title === 'string' &&
            continueCount < CONTINUE_MAX
        ) {
            const known = continues.get(foldName(title));
            if (known) item = { type, title: known };
        } else if (type === 'mood' && typeof mood === 'string') {
            const known = AI_CHIP_MOODS.find((m) => m === mood);
            if (known && (known !== 'tv_now' || sources.liveTv)) item = { type, mood: known };
        }
        if (!item) continue;
        const key =
            item.type === 'mood' ? `mood:${item.mood}` : `${item.type}:${foldName(item.title)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (item.type === 'like') likeCount++;
        if (item.type === 'continue') continueCount++;
        out.push(item);
    }
    return out;
}

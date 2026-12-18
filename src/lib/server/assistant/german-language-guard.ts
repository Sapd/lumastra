// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * English words that give away a mixed-language German text, in one place.
 *
 * Three guards look for them, each with its own tolerance, so each keeps its own
 * extras on top of the shared function words:
 *
 * - the stored taste narrative (`assistant-dossier/narrative.ts`),
 * - the final answer (`assistant-output-guard.ts`),
 * - suggestion chips (`chip-validation.ts`).
 *
 * Entries are regex fragments for a whole word (`matches?`). The builder
 * escapes nothing: keep them to letters, `?`, `|`-free alternatives and
 * `\s+` between the words of a phrase.
 *
 * @module server/assistant/german-language-guard
 */

/** Function words no German sentence contains; shared by every guard. */
export const ENGLISH_FUNCTION_WORDS: readonly string[] = ['the', 'and', 'with'];

/** Extras of the narrative guard: hedging verbs and common function words. */
export const NARRATIVE_ENGLISH_EXTRAS: readonly string[] = [
    'seems?',
    'seemt',
    'seemed',
    'appears?',
    'tends?',
    'noticeable',
    'without',
    'while',
    'often',
    'their',
    'they',
    'subtitles',
    'is',
    'are',
    'be',
    'being',
    'highly',
    'to',
];

/**
 * Extras of the answer guard. Lower case on purpose (the guard is case
 * sensitive: a capitalised word may be a title), except the two filler nouns
 * the model likes to capitalise.
 */
export const ANSWER_ENGLISH_EXTRAS: readonly string[] = [
    'seems',
    'yet',
    'much',
    'however',
    'really',
    'maybe',
    'because',
    'which',
    'would',
    'could',
    'should',
    'your',
    'about',
    'just',
    'very',
    'from',
    'have',
    'has',
    'though',
    'closest',
    'Closest',
    'matches?',
    'Match(?:es)?',
    'vibes?',
    'Vibes?',
    'anyway',
    'actually',
    'pretty',
    'stuff',
    'additionally',
    'is',
    'are',
    'to',
    'will',
    'season',
    'episodes?',
    // Adverbs and phrases the model drops into German sentences; `swapEnglishWords`
    // in the output guard fixes the common ones in place.
    '[Cc]urrently',
    '[Aa]lready',
    '[Rr]ight\\s+now',
    'at\\s+(?:Season|Episode)\\s+\\d+',
    'Known-Facts',
    '[Ii]nstead',
    '[Ii]nstead',
];

/** Extras of the chip guard, words: English function words (lower case only: "The" starts a title). */
export const CHIP_ENGLISH_WORDS: readonly string[] = [
    'like',
    'something',
    'for',
    'what',
    'where',
    'show',
    'new',
];

/** Extras of the chip guard, phrases: English chip wording, any case. */
export const CHIP_ENGLISH_PHRASES: readonly string[] = [
    'something',
    'anything',
    'tonight',
    'movies?',
    'similar\\s+to',
    'show\\s+me',
    'recommend(?:ation)?s?',
    'surprise\\s+me',
    'the\\s+best',
];

/** What counts as the edge of a word. */
export type WordBoundary =
    /** A letter or digit of any script on either side is not an edge. */
    | 'letters-digits'
    /** A letter or a hyphen on either side is not an edge ("the-end" is one word). */
    | 'letters-hyphen'
    /** Plain `\b`: ASCII word edges. */
    | 'ascii';

const EDGES: Record<WordBoundary, readonly [string, string]> = {
    'letters-digits': ['(?<![\\p{L}\\p{N}])', '(?![\\p{L}\\p{N}])'],
    'letters-hyphen': ['(?<![\\p{L}-])', '(?![\\p{L}-])'],
    ascii: ['\\b', '\\b'],
};

/**
 * One regex over the union of the given word sets. Not global: `.test()` is
 * safe to call repeatedly.
 */
export function buildEnglishWordMatcher(
    sets: ReadonlyArray<readonly string[]>,
    options: { boundary: WordBoundary; ignoreCase: boolean },
): RegExp {
    const words = [...new Set(sets.flat())];
    const [before, after] = EDGES[options.boundary];
    return new RegExp(`${before}(?:${words.join('|')})${after}`, options.ignoreCase ? 'iu' : 'u');
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Did the search find the title the user NAMED?
 *
 * A small model asked for "Dexter: Resurrection" gets "Resurrection" (a 2014
 * series) back from a similarity search and tracks that instead. The server
 * can see that no result carries the requested name, so the tool says so
 * (`exactNameMatch: false`) and tells the model what to do next, instead of
 * leaving it to notice.
 *
 * A name matches a row when, after folding case, accents and punctuation, the
 * requested name equals one of the row's titles (display, original, English: so
 * a translation the library holds counts) or appears in it as whole words
 * ("Dune" in "Dune: Part Two"). The reverse does not count: "Dexter: Resurrection"
 * is NOT found in "Resurrection".
 *
 * @module server/assistant/assistant-tools/name-match
 */

import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import { untrustedInline } from './untrusted-text.js';
import type { AssistantToolContext } from './types.js';

/** Lower case, no accents, letters and digits separated by single spaces. */
export function normalizeName(text: string): string {
    return text
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/ß/g, 'ss')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

/** The name without a trailing release year ("Dune 2021", "Dune (2021)"). */
function withoutYear(query: string): string {
    // A query that IS a year ("1917", "2012") is the title: strip only what trails a name.
    const stripped = query.replace(/[\s(]*(?:19|20)\d{2}\)?\s*$/, '');
    return normalizeName(stripped) === '' ? query : stripped;
}

const MAX_NAME_WORDS = 6;

/** Each word without a plural s (words of four letters or more, so "bus" and "gas" stay). */
function singular(name: string): string {
    return name
        .split(' ')
        .map((word) =>
            word.length >= 4 && word.endsWith('s') && !word.endsWith('ss')
                ? word.slice(0, -1)
                : word,
        )
        .join(' ');
}

/** Short enough to be a title rather than a description of what the user wants. */
export function looksLikeTitleQuery(query: string): boolean {
    const words = normalizeName(query).split(' ').filter(Boolean);
    return words.length > 0 && words.length <= MAX_NAME_WORDS;
}

type NamedRow = Pick<AssistantMovieRow, 'title'> &
    Partial<Pick<AssistantMovieRow, 'original_title' | 'english_title'>>;

/** The requested name equals, or sits as whole words inside, one of the row's titles. */
export function titleMatchesName(query: string, row: NamedRow): boolean {
    const wanted = normalizeName(withoutYear(query));
    if (wanted === '') return false;
    return [row.title, row.original_title, row.english_title].some((candidate) => {
        if (!candidate) return false;
        const have = normalizeName(candidate);
        if (have === wanted || ` ${have} `.includes(` ${wanted} `)) return true;
        // "discounter" names "The Discounters": a plural s on either side still counts.
        return (
            singular(have) === singular(wanted) ||
            ` ${singular(have)} `.includes(` ${singular(wanted)} `)
        );
    });
}

/**
 * Summary fields for a query whose NAMED title was not found: `exactNameMatch:
 * false` and a note. Empty when it was found (the tokens of an all-clear are
 * paid in every later round) and when the query reads as a description, not a
 * name. `ctx.canRequest` decides whether the model may offer a request.
 */
export function nameMatchFields(
    query: string,
    rows: readonly NamedRow[],
    ctx: Pick<AssistantToolContext, 'canRequest'>,
): Record<string, unknown> {
    if (!looksLikeTitleQuery(query)) return {};
    if (rows.some((row) => titleMatchesName(query, row))) return {};
    const offer = ctx.canRequest
        ? 'Offer to request it: ask once, and when the user agrees call create_request with the exact title they named (they confirm on a card).'
        : 'This user cannot make requests: do not offer one.';
    return {
        exactNameMatch: false,
        nameNote: `No result is named "${untrustedInline(query, 80)}". If the user asked for that title by name, it is NOT in the library: say so, never present a differently named title as that one (not even a similar one), and show no card for it. ${offer} Ignore this when the query was a theme, not a title.`,
    };
}

/** Add summary fields to a tool result that is JSON; any other result is returned as it was. */
export function withSummaryFields<T extends { summaryForModel: string }>(
    result: T,
    fields: Record<string, unknown>,
): T {
    if (Object.keys(fields).length === 0) return result;
    try {
        const parsed: unknown = JSON.parse(result.summaryForModel);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;
        return { ...result, summaryForModel: JSON.stringify({ ...parsed, ...fields }) };
    } catch {
        return result;
    }
}

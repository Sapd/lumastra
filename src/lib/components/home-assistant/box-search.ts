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
import { buildSubtitle, v1TypeToUiMediaType } from '$lib/utils/search/transformers';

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
/** Results shown in the box under "All"; the ⌘F overlay has the rest. */
export const SEARCH_RESULT_LIMIT = 8;
/** Fetched under "All", so grouping episodes still leaves a full list. */
export const SEARCH_FETCH_LIMIT = 16;
/** Results fetched and shown under one filter (the list scrolls). */
export const FILTERED_RESULT_LIMIT = 20;
/** Episodes of one series shown under "All"; the rest are one click away. */
export const EPISODES_PER_SERIES = 2;
/** Guide entries under the TV filter. */
export const PROGRAM_FILTER_LIMIT = 12;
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

/** What the box's results are narrowed to. */
export type SearchFilter = 'all' | 'series' | 'episode' | 'movie' | 'music' | 'tv';

/** The `types` the search endpoint takes for each library filter. */
export const FILTER_TYPES: Readonly<Record<'series' | 'episode' | 'movie' | 'music', string>> = {
    series: 'series',
    episode: 'episode',
    movie: 'movie',
    music: 'track,album,artist',
};

const FILTER_HINTS: ReadonlyArray<readonly [Exclude<SearchFilter, 'all'>, RegExp]> = [
    // "S2E4", "s02e04", "Folge 3", "Staffel 2", "episode 5": an episode.
    [
        'episode',
        /\b(s\d{1,2}\s*e\d{1,3}|folgen?|episoden?|episodes?|staffel\s*\d+|season\s*\d+)\b/iu,
    ],
    ['movie', /\b(film|filme|movie|movies)\b/iu],
    ['music', /\b(song|songs|lied|lieder|album|alben|albums|musik|music|playlist)\b/iu],
    ['tv', /\b(im tv|on tv|live|sender|channel|programm|tv guide|fernsehen)\b/iu],
];

/**
 * The filter the text itself asks for ("Folge 3 von X" → episodes, "Film mit
 * Y" → movies), or null. Only a suggestion: a filter the user picked wins.
 */
export function filterFromText(text: string, liveTv: boolean): SearchFilter | null {
    for (const [filter, pattern] of FILTER_HINTS) {
        if (filter === 'tv' && !liveTv) continue;
        if (pattern.test(text)) return filter;
    }
    return null;
}

/**
 * Under "All", a series must not be buried under its own episodes: keep at
 * most {@link EPISODES_PER_SERIES} per series and count the rest.
 */
export function groupEpisodes(
    items: readonly SearchResultItem[],
    limit: number,
): { items: SearchResultItem[]; hiddenEpisodes: number } {
    const perSeries = new Map<string, number>();
    const kept: SearchResultItem[] = [];
    let hiddenEpisodes = 0;
    for (const item of items) {
        if (item.type === 'episode') {
            const series = item.context?.series?.id ?? item.context?.series?.title ?? item.title;
            const seen = perSeries.get(series) ?? 0;
            if (seen >= EPISODES_PER_SERIES) {
                hiddenEpisodes++;
                continue;
            }
            perSeries.set(series, seen + 1);
        }
        if (kept.length < limit) kept.push(item);
        else if (item.type === 'episode') hiddenEpisodes++;
    }
    return { items: kept, hiddenEpisodes };
}

/** What is sent to the search: the text without the filter's hint words. */
export interface ParsedSearch {
    readonly query: string;
    readonly season?: number;
    readonly episode?: number;
}

/** Episodes fetched when a season or episode number narrows them. */
export const NUMBERED_EPISODE_LIMIT = 50;

const STRIP: Readonly<Partial<Record<SearchFilter, RegExp>>> = {
    episode:
        /\b(s\d{1,2}\s*e\d{1,3}|(folgen?|episoden?|episodes?|staffel|season)(\s*\d+)?|von|of|der|die|das|the)\b/giu,
    movie: /\b(film|filme|movie|movies|mit|with)\b/giu,
    music: /\b(song|songs|lied|lieder|album|alben|albums|musik|music|playlist|von|by)\b/giu,
};

function firstNumber(text: string, pattern: RegExp): number | undefined {
    const match = pattern.exec(text);
    return match ? Number(match[1]) : undefined;
}

/**
 * "Quillon Folge 7" under Episodes searches "Quillon" for episode 7: the hint
 * words that chose the filter would otherwise match nothing. Falls back to
 * the full text when stripping would leave too little to search.
 */
export function parseSearchText(text: string, filter: SearchFilter): ParsedSearch {
    const trimmed = text.trim();
    const pattern = STRIP[filter];
    const stripped = pattern ? trimmed.replace(pattern, ' ').replace(/\s+/g, ' ').trim() : trimmed;
    const query = stripped.length >= MIN_SEARCH_LENGTH ? stripped : trimmed;
    if (filter !== 'episode') return { query };
    const sxe = /\bs(\d{1,2})\s*e(\d{1,3})\b/iu.exec(trimmed);
    return {
        query,
        season: sxe ? Number(sxe[1]) : firstNumber(trimmed, /\b(?:staffel|season)\s*(\d{1,2})\b/iu),
        episode: sxe
            ? Number(sxe[2])
            : firstNumber(trimmed, /\b(?:folgen?|episoden?|episodes?)\s*(\d{1,3})\b/iu),
    };
}

/** Episodes with the asked-for season / episode number first, the rest after. */
export function rankNumberedEpisodes(
    items: readonly SearchResultItem[],
    parsed: ParsedSearch,
): SearchResultItem[] {
    if (parsed.season === undefined && parsed.episode === undefined) return [...items];
    const fits = (item: SearchResultItem): boolean =>
        (parsed.season === undefined || item.context?.seasonNumber === parsed.season) &&
        (parsed.episode === undefined || item.context?.episodeNumber === parsed.episode);
    return [...items.filter(fits), ...items.filter((item) => !fits(item))];
}

/**
 * Fill in season / episode numbers the main search left out, from the
 * episode search (same ids). Rows that already carry them are unchanged.
 */
export function withEpisodeNumbers(
    items: readonly SearchResultItem[],
    numbers: ReadonlyArray<{
        id: string;
        seasonNumber?: number | null;
        episodeNumber?: number | null;
    }>,
): SearchResultItem[] {
    const byId = new Map(numbers.map((n) => [n.id, n]));
    return items.map((item) => {
        if (item.type !== 'episode' || item.context?.episodeNumber != null) return item;
        const found = byId.get(item.catalogId ?? item.id) ?? byId.get(item.id);
        if (found?.episodeNumber == null) return item;
        return {
            ...item,
            context: {
                ...item.context,
                seasonNumber: found.seasonNumber ?? undefined,
                episodeNumber: found.episodeNumber,
            },
        } as SearchResultItem;
    });
}

/** "S2 E8" for an episode row, when its numbers are known. */
export function episodeLabel(item: SearchResultItem): string {
    const season = item.context?.seasonNumber;
    const episode = item.context?.episodeNumber;
    if (item.type !== 'episode' || episode == null) return '';
    return season != null ? `S${season} E${episode}` : `E${episode}`;
}

/** Rows in the compact strip above the input during a conversation. */
export const STRIP_RESULT_LIMIT = 4;
/** More words than this is a sentence for the assistant, not a lookup. */
export const STRIP_MAX_WORDS = 4;

/**
 * The draft looks like a lookup ("dune", "the long harbour") rather than a
 * sentence or a question: worth a results strip while a conversation is on
 * screen. Searching is cheap and read-only, so the rule only keeps the strip
 * from flashing under every follow-up.
 */
export function looksLikeLookup(text: string): boolean {
    if (text.includes('?')) return false;
    const count = words(text).length;
    return count > 0 && count <= STRIP_MAX_WORDS;
}

/** Video kinds the Play button starts directly (a series opens its details). */
const PLAYABLE_TYPES = new Set([
    'movie',
    'episode',
    'home_video',
    'training',
    'educational',
    'personal',
]);

/** The row can start playback from the list: in the library and a single playable item. */
export function canPlayResult(item: SearchResultItem): boolean {
    if (!PLAYABLE_TYPES.has(item.type)) return false;
    return item.availability?.hasFile ?? item.availability?.isAvailable ?? false;
}

/**
 * The type a row shows, singular: "Movie", "Series", "Episode". Other kinds
 * keep their category label (undefined here).
 */
export function rowTypeLabel(categoryKey: string): string | undefined {
    switch (categoryKey) {
        case 'movie':
            return m.home_assistant_type_movie();
        case 'tv':
            return m.home_assistant_type_series();
        case 'episode':
            return m.home_assistant_type_episode();
        default:
            return undefined;
    }
}

/**
 * The series title for an episode (its "S1 E7" sits in the type line, see
 * `episodeLabel`); the matched alias or author for others.
 */
export function rowSubtitle(item: SearchResultItem): string {
    if (item.type === 'episode') return item.context?.series?.title ?? '';
    return buildSubtitle(item);
}

/** The category (icon, colour, label) a result belongs to. */
export function categoryKeyOf(item: SearchResultItem): string {
    if (item.type === 'track' || item.type === 'album' || item.type === 'artist') return 'music';
    return v1TypeToUiMediaType(item.type);
}

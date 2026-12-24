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
import { secondaryTitle } from '$lib/utils/search/matched-title';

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
/** Results shown in the box under "All"; the filter chips have the rest. */
export const SEARCH_RESULT_LIMIT = 14;
/**
 * Fetched under "All". Well above what is shown: a franchise with dozens of
 * audiobooks fills four of five places of the server's list, so its films only
 * appear further down (see {@link videosFirst}).
 */
export const SEARCH_FETCH_LIMIT = 50;
/** Description matches fetched under "All" (only a few are shown). */
export const DESCRIPTION_FETCH_LIMIT = 16;
/** Films and series moved to the front under "All"; the other places stay mixed. */
export const VIDEOS_FIRST_LIMIT = 10;
/**
 * Scores this close to the best one are the same quality of match: the
 * difference comes from title length and extra text, not from the words found.
 */
export const NEAR_TIE_SCORE = 0.1;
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

/** The search overlay's category key of each box filter (the keys the chips use). */
export const CATEGORY_OF_FILTER: Readonly<Record<Exclude<SearchFilter, 'all'>, string>> = {
    series: 'tv',
    episode: 'episode',
    movie: 'movie',
    music: 'music',
    tv: 'livetv_program',
};

const FILTER_OF_CATEGORY: Readonly<Record<string, SearchFilter>> = Object.fromEntries(
    Object.entries(CATEGORY_OF_FILTER).map(([filter, key]) => [key, filter as SearchFilter]),
);

/**
 * The single filter a category selection comes down to, for the rules that
 * only know one ("Folge 3" stripping, episode numbers): none or several
 * categories, or one without such a rule, are "all".
 */
export function filterOfCategories(categories: readonly string[]): SearchFilter {
    return categories.length === 1 ? (FILTER_OF_CATEGORY[categories[0]] ?? 'all') : 'all';
}

/** What `types` of `GET /api/search` each category is called (the public name of series, the music kinds). */
const API_TYPES_OF_CATEGORY: Readonly<Record<string, string>> = {
    tv: 'series',
    music: 'track,album,artist',
};

/** The `types` value for these categories; undefined (everything) when none is given. */
export function searchTypesFor(categories: readonly string[]): string | undefined {
    if (categories.length === 0) return undefined;
    return categories.map((key) => API_TYPES_OF_CATEGORY[key] ?? key).join(',');
}

/** Categories whose rows can match on their description (and so take the full-text pass). */
export const DESCRIPTION_CATEGORIES: ReadonlySet<string> = new Set([
    'movie',
    'tv',
    'episode',
    'audiobook',
]);

/** Description-only matches shown under "All" after the title matches. */
export const DESCRIPTION_EXTRA_LIMIT = 6;

/** The row matched on its description or a keyword, not on its title. */
export function isBroaderMatch(item: SearchResultItem): boolean {
    return item.reason?.kind === 'overview' || item.reason?.kind === 'keyword';
}

/**
 * The search tips the box shows before typing: the operators the search
 * understands (episode numbers, year range, minimum rating, genre, exclusion).
 * Not translated: they are syntax.
 */
export const SEARCH_TIPS: readonly string[] = [
    'S3E7',
    'year:2020-2024',
    'rating:>8',
    'genre:action',
    '-horror',
];

interface FilterHint {
    readonly filter: Exclude<SearchFilter, 'all'>;
    readonly pattern: RegExp;
    /** A word that is also a common title start ("Live Free or Die Hard"): only counts at the end. */
    readonly endOnly?: boolean;
    /** At the start the hint must be followed by a connector ("Film mit …"): "Movie Night" is a title. */
    readonly startConnector?: boolean;
}

const HINT_CONNECTORS = new Set([
    'mit',
    'with',
    'von',
    'by',
    'über',
    'ueber',
    'about',
    'from',
    'aus',
]);

const FILTER_HINTS: readonly FilterHint[] = [
    // "S2E4", "s02e04", "Folge 3", "Staffel 2", "episode 5": an episode.
    {
        filter: 'episode',
        pattern:
            /\b(s\d{1,2}\s*e\d{1,3}|(?:folgen?|episoden?|episodes?)(?:\s*\d+)?|staffel\s*\d+|season\s*\d+)\b/giu,
    },
    { filter: 'movie', pattern: /\b(film|filme|movie|movies)\b/giu, startConnector: true },
    {
        filter: 'music',
        pattern: /\b(song|songs|lied|lieder|album|alben|albums|musik|music|playlist)\b/giu,
        startConnector: true,
    },
    { filter: 'tv', pattern: /\b(im tv|on tv|sender|channel|programm|tv guide|fernsehen)\b/giu },
    { filter: 'tv', pattern: /\blive\b/giu, endOnly: true },
];

/** Words that may stand in front of a hint ("ein Film mit …", "das neue Album von …"). */
const HINT_LEADING_FILLER = new Set([
    'ein',
    'eine',
    'einen',
    'einem',
    'der',
    'die',
    'das',
    'den',
    'dem',
    'neue',
    'neuer',
    'neues',
    'neuen',
    'welche',
    'welcher',
    'a',
    'an',
    'the',
    'new',
    'some',
]);

const wordCount = (text: string): number => text.split(/\s+/u).filter(Boolean).length;

/**
 * A hint counts only when it frames the text instead of sitting inside a
 * title: more words than the hint phrase itself, and the phrase at the end, or
 * at the start (behind at most two filler words like "ein" / "das neue").
 */
function hintFits(text: string, match: RegExpMatchArray, hint: FilterHint): boolean {
    const start = match.index ?? 0;
    const phrase = match[0];
    if (wordCount(text) <= wordCount(phrase)) return false;
    const before = text.slice(0, start).trim();
    const after = text.slice(start + phrase.length).replace(/[\s.,;:!?]+$/u, '');
    if (after === '') return true;
    if (hint.endOnly) return false;
    const leading = before.toLowerCase().split(/\s+/u).filter(Boolean);
    if (leading.length > 2 || !leading.every((word) => HINT_LEADING_FILLER.has(word))) return false;
    if (!hint.startConnector) return true;
    const next = after.trim().split(/\s+/u)[0]?.toLowerCase() ?? '';
    return HINT_CONNECTORS.has(next);
}

/**
 * The filter the text itself asks for ("Folge 3 von X" → episodes, "Film mit
 * Y" → movies), or null. Only a suggestion: a filter the user picked wins (the
 * box reads this only while none is picked). A hint word inside a title
 * ("Live Free or Die Hard", "The Movie Night") asks for nothing.
 */
export function filterFromText(text: string, liveTv: boolean): SearchFilter | null {
    const trimmed = text.trim();
    for (const hint of FILTER_HINTS) {
        if (hint.filter === 'tv' && !liveTv) continue;
        for (const match of trimmed.matchAll(hint.pattern)) {
            if (hintFits(trimmed, match, hint)) return hint.filter;
        }
    }
    return null;
}

/**
 * Under "All", films and series that match as well as the best result come
 * before audiobooks, music and the rest, so one type with many near-identical
 * titles cannot push them off the list. A title typed in full stays on top
 * whatever its type, and a clearly weaker film gains nothing.
 */
export function videosFirst(items: readonly SearchResultItem[], query: string): SearchResultItem[] {
    const best = items[0]?.score;
    if (best === undefined) return [...items];
    const wanted = query.trim().toLowerCase();
    const isVideo = (item: SearchResultItem) => item.type === 'movie' || item.type === 'series';
    const exact = items.filter((item) => item.title.trim().toLowerCase() === wanted);
    const videos = items
        .filter(
            (item) =>
                isVideo(item) &&
                !exact.includes(item) &&
                !isMissingFromLibrary(item) &&
                (item.score ?? 0) >= best - NEAR_TIE_SCORE,
        )
        .slice(0, VIDEOS_FIRST_LIMIT);
    const moved = new Set([...exact, ...videos]);
    return [
        ...exact.filter(isVideo),
        ...exact.filter((item) => !isVideo(item)),
        ...videos,
        ...items.filter((item) => !moved.has(item)),
    ];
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

/** A title the library lacks (catalog-only, shown when the install allows it). */
export function isMissingFromLibrary(item: SearchResultItem): boolean {
    return item.availability?.isAvailable === false;
}

/**
 * Titles the library has first, then the ones it lacks, each in search order,
 * so the list can show them under two headings and the keyboard order matches.
 */
export function libraryFirst(items: readonly SearchResultItem[]): SearchResultItem[] {
    const missing = items.filter(isMissingFromLibrary);
    if (missing.length === 0) return [...items];
    return [...items.filter((item) => !isMissingFromLibrary(item)), ...missing];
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
    const season = sxe
        ? Number(sxe[1])
        : firstNumber(trimmed, /\b(?:staffel|season)\s*(\d{1,2})\b/iu);
    const episode = sxe
        ? Number(sxe[2])
        : firstNumber(trimmed, /\b(?:folgen?|episoden?|episodes?)\s*(\d{1,3})\b/iu);
    // Both numbers and a name: send "Name S2E2", which the search answers from
    // the series ("Stromberg" alone matches no episode TITLE, so it found nothing).
    const exact =
        season !== undefined && episode !== undefined && stripped.length >= MIN_SEARCH_LENGTH
            ? `${stripped} S${season}E${episode}`
            : query;
    return { query: exact, season, episode };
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
    // The matched title sits next to the title (see `rowMatchedTitle`), not here.
    return buildSubtitle({ ...item, matchedTitle: undefined });
}

/**
 * The title the text matched when it is not the one shown: "Die
 * Feuerzangenbowle (The Punch Bowl)" for "punch bowl". Shown in brackets after
 * the title, so the row says why it is there.
 */
export function rowMatchedTitle(item: SearchResultItem): string {
    if (item.type === 'episode') return '';
    return secondaryTitle(item.matchedTitle, item.title) ?? '';
}

/** The category (icon, colour, label) a result belongs to. */
export function categoryKeyOf(item: SearchResultItem): string {
    if (item.type === 'track' || item.type === 'album' || item.type === 'artist') return 'music';
    return v1TypeToUiMediaType(item.type);
}

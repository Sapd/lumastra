// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the homepage box does while the user types, before Enter: the library
 * and guide search (results, filter, keyboard pick), the strip of rows above
 * a running conversation, and the quick answer after a pause. Runes state and
 * the effects that feed it; the pure rules live in box-search.ts.
 *
 * Create it while the component initialises: the constructor registers the
 * effects. The inputs come in as getters so every read stays reactive.
 */

import { untrack } from 'svelte';
import * as aiApi from '$lib/api/ai';
import * as contentApi from '$lib/api/content';
import type { SearchResultItem } from '$lib/api/content';
import { searchEpisodeNumbers } from '$lib/api/episode-numbers';
import { searchPrograms, groupProgramAirings } from '$lib/api/livetv-playback';
import type { GroupedProgramSearchResult } from '$lib/schemas/livetv';
import { HTTP_TOO_MANY_REQUESTS } from './assistant-chat.svelte.js';
import {
    FILTER_TYPES,
    FILTERED_RESULT_LIMIT,
    MIN_SEARCH_LENGTH,
    PROGRAM_FILTER_LIMIT,
    PROGRAM_RESULT_LIMIT,
    SEARCH_FETCH_LIMIT,
    QUICK_PAUSE_AFTER_ABORT_MS,
    QUICK_PAUSE_MS,
    QuickAnswerCache,
    QuickPassBudget,
    SEARCH_DEBOUNCE_MS,
    STRIP_RESULT_LIMIT,
    looksLikeLookup,
    SEARCH_RESULT_LIMIT,
    filterFromText,
    groupEpisodes,
    NUMBERED_EPISODE_LIMIT,
    parseSearchText,
    rankNumberedEpisodes,
    withEpisodeNumbers,
    instantQuestions,
    shouldAutoAsk,
    type QuickState,
    type SearchFilter,
    libraryFirst,
} from './box-search';

export const RESULTS_ID = 'home-assistant-results';
export const STRIP_ID = 'home-assistant-strip-results';
export const stripOptionId = (index: number): string => `${STRIP_ID}-${index}`;
export const resultOptionId = (index: number): string => `${RESULTS_ID}-${index}`;

/** What picking a row does; the component knows how to open and play. */
export interface PickActions {
    open(item: SearchResultItem, query?: string): void;
    play(item: SearchResultItem, query?: string): void;
}

/** The statuses that switch the quick answer off for the page. */
const QUICK_REFUSAL_STATUSES: ReadonlySet<number> = new Set([HTTP_TOO_MANY_REQUESTS, 403, 503]);

export interface SearchInputs {
    isOpen(): boolean;
    messageCount(): number;
    waiting(): boolean;
    draft(): string;
    hasLiveTv(): boolean;
}

export class BoxSearchState {
    // ── Search while typing (before Enter; spec Part C) ──────────────────────
    /** null until the first search for the current text is back. */
    searchResults = $state<SearchResultItem[] | null>(null);
    /** The text `searchResults` belong to. */
    resultsFor = $state('');
    programResults = $state<GroupedProgramSearchResult[]>([]);
    /** The filter the user clicked; null follows the text (see filterFromText). */
    chosenFilter = $state<SearchFilter | null>(null);
    searchLoading = $state(false);
    /** The result the arrow keys picked; -1 is none (Enter asks the assistant). */
    activeResult = $state(-1);
    quick = $state<QuickState>({ status: 'idle' });
    /** Off for this page after the assistant said it cannot answer (limit, unavailable). */
    quickOff = $state(false);

    // ── Search during a conversation: a strip of rows above the input ────────
    stripResults = $state<SearchResultItem[]>([]);
    /** The text `stripResults` belong to. */
    stripResultsFor = $state('');
    /** The row the arrow keys picked in the strip; -1 is none (Enter sends). */
    stripActive = $state(-1);
    /** Escape hid the strip for this text; typing on shows it again. */
    stripHiddenFor = $state('');

    private readonly inputs: SearchInputs;
    private readonly quickCache = new QuickAnswerCache();
    private readonly quickBudget = new QuickPassBudget();
    // Plain variables, not state: the quick-pass effect must not rerun on them.
    private quickFor = '';
    private quickTypedAt = 0;
    /** The text a pass already ran for: one try per text, even if it failed. */
    private quickTriedFor = '';
    private quickPauseMs = QUICK_PAUSE_MS;
    private quickController: AbortController | null = null;

    /**
     * The text being searched: what is typed into a NEW question. A follow-up
     * in a conversation is a question about it, not a search.
     */
    readonly searchText = $derived.by(() =>
        this.inputs.isOpen() && this.inputs.messageCount() === 0 && !this.inputs.waiting()
            ? this.inputs.draft().trim()
            : '',
    );
    readonly searching = $derived(this.searchText.length >= MIN_SEARCH_LENGTH);
    /**
     * The draft during a conversation, when it looks like a title lookup: the
     * strip searches it, the follow-up itself is unchanged.
     */
    readonly stripText = $derived.by(() => {
        if (!this.inputs.isOpen() || this.inputs.messageCount() === 0) return '';
        const text = this.inputs.draft().trim();
        return text.length >= MIN_SEARCH_LENGTH && looksLikeLookup(text) ? text : '';
    });
    readonly stripRows = $derived(
        this.stripText &&
            this.stripResultsFor === this.stripText &&
            this.stripHiddenFor !== this.stripText
            ? this.stripResults
            : [],
    );
    readonly stripShown = $derived(this.stripRows.length > 0);
    readonly activeFilter = $derived.by<SearchFilter>(
        () =>
            this.chosenFilter ?? filterFromText(this.searchText, this.inputs.hasLiveTv()) ?? 'all',
    );
    /**
     * On screen: the last results, kept while the next ones load (no flicker).
     * Under "All" a series is not buried under its own episodes.
     */
    readonly grouped = $derived(
        this.searching && this.searchResults
            ? this.activeFilter === 'all'
                ? groupEpisodes(this.searchResults, SEARCH_RESULT_LIMIT)
                : { items: this.searchResults, hiddenEpisodes: 0 }
            : null,
    );
    /** Library titles first, titles it lacks last (their own heading in the list). */
    readonly shownResults = $derived(this.grouped ? libraryFirst(this.grouped.items) : null);
    /** What `resultsFor` reads when the results on screen are those of this text and filter. */
    readonly resultsKey = $derived(
        this.activeFilter === 'all' ? this.searchText : `${this.activeFilter}:${this.searchText}`,
    );
    readonly filters = $derived.by<SearchFilter[]>(() => [
        'all',
        'series',
        'episode',
        'movie',
        'music',
        ...(this.inputs.hasLiveTv() ? (['tv'] as const) : []),
    ]);
    /** The results of exactly this text: what the quick pass decides on. */
    readonly exactResults = $derived(
        this.searching && this.resultsFor === this.searchText ? this.searchResults : null,
    );
    readonly questions = $derived(instantQuestions(this.shownResults ?? []));

    constructor(inputs: SearchInputs) {
        this.inputs = inputs;

        $effect(() => () => this.quickController?.abort());

        // Library and guide results for the text, shortly after each keystroke.
        // Earlier results stay on screen until the new ones arrive.
        $effect(() => {
            const text = this.searchText;
            this.activeResult = -1;
            if (text.length < MIN_SEARCH_LENGTH) {
                this.searchResults = null;
                this.resultsFor = '';
                this.programResults = [];
                this.searchLoading = false;
                return;
            }
            const filter = this.activeFilter;
            const hasLiveTv = this.inputs.hasLiveTv();
            const parsed = parseSearchText(text, filter);
            const numbered = parsed.season !== undefined || parsed.episode !== undefined;
            const withLibrary = filter !== 'tv';
            const withGuide = hasLiveTv && (filter === 'all' || filter === 'tv');
            const controller = new AbortController();
            const timer = setTimeout(async () => {
                this.searchLoading = true;
                const [library, guide, episodeNumbers] = await Promise.all([
                    withLibrary
                        ? contentApi
                              .search(parsed.query, {
                                  limit:
                                      filter === 'all'
                                          ? SEARCH_FETCH_LIMIT
                                          : numbered
                                            ? NUMBERED_EPISODE_LIMIT
                                            : FILTERED_RESULT_LIMIT,
                                  types: filter === 'all' ? undefined : FILTER_TYPES[filter],
                                  signal: controller.signal,
                              })
                              .catch(() => null)
                        : Promise.resolve({ data: { items: [] } }),
                    withGuide ? searchPrograms(text, 30).catch(() => null) : Promise.resolve(null),
                    // Season and episode numbers, for "Folge 8" and the row labels.
                    filter === 'episode'
                        ? searchEpisodeNumbers(parsed.query, {
                              limit: NUMBERED_EPISODE_LIMIT,
                              signal: controller.signal,
                          }).catch(() => null)
                        : Promise.resolve(null),
                ]);
                if (controller.signal.aborted) return;
                this.activeResult = -1;
                const fetched = library?.data?.items
                    ? withEpisodeNumbers(library.data.items, episodeNumbers?.data?.items ?? [])
                    : undefined;
                const items = fetched
                    ? rankNumberedEpisodes(fetched, parsed).slice(
                          0,
                          filter === 'all' ? SEARCH_FETCH_LIMIT : FILTERED_RESULT_LIMIT,
                      )
                    : undefined;
                this.searchResults = items ?? [];
                // A failed search is not "nothing matches": leave it undecided, so
                // the quick pass does not take it for a title missing from the library.
                // A narrowed list says nothing about the rest of the library either.
                this.resultsFor =
                    items && filter === 'all' ? text : items ? `${filter}:${text}` : '';
                this.programResults = guide?.data
                    ? groupProgramAirings(guide.data.items).slice(
                          0,
                          filter === 'tv' ? PROGRAM_FILTER_LIMIT : PROGRAM_RESULT_LIMIT,
                      )
                    : [];
                this.searchLoading = false;
            }, SEARCH_DEBOUNCE_MS);
            return () => {
                clearTimeout(timer);
                controller.abort();
            };
        });

        // The strip's rows: library only, a few, shortly after each keystroke.
        $effect(() => {
            const text = this.stripText;
            this.stripActive = -1;
            if (!text) {
                this.stripResults = [];
                this.stripResultsFor = '';
                return;
            }
            const controller = new AbortController();
            const timer = setTimeout(async () => {
                const library = await contentApi
                    .search(text, { limit: SEARCH_FETCH_LIMIT, signal: controller.signal })
                    .catch(() => null);
                if (controller.signal.aborted) return;
                const items = library?.data?.items;
                // A failed search leaves the strip as it was rather than empty.
                if (!items) return;
                this.stripResults = groupEpisodes(items, STRIP_RESULT_LIMIT).items;
                this.stripResultsFor = text;
            }, SEARCH_DEBOUNCE_MS);
            return () => {
                clearTimeout(timer);
                controller.abort();
            };
        });

        // The quick answer: after a pause in typing, when the text is more than a
        // title the results already show (see shouldAutoAsk). The pause counts
        // from the last keystroke, not from when the results arrived.
        $effect(() => {
            const text = this.searching ? this.searchText : '';
            const results = this.exactResults;
            const off = this.quickOff;
            if (text !== this.quickFor) {
                if (this.quickController) {
                    // Thrown away mid-answer: wait longer before the next one.
                    this.quickController.abort();
                    this.quickPauseMs = QUICK_PAUSE_AFTER_ABORT_MS;
                }
                this.quickController = null;
                this.quickFor = text;
                this.quickTypedAt = Date.now();
                const cached = text ? this.quickCache.get(text) : undefined;
                this.quick = cached ? { status: 'done', answer: cached } : { status: 'idle' };
            }
            if (
                !text ||
                off ||
                this.quickTriedFor === text ||
                untrack(() => this.quick.status) !== 'idle'
            ) {
                return;
            }
            const wait = Math.max(0, this.quickTypedAt + this.quickPauseMs - Date.now());
            const timer = setTimeout(() => {
                if (
                    this.quickFor !== text ||
                    this.quickController ||
                    !shouldAutoAsk(text, results)
                ) {
                    return;
                }
                if (this.quickBudget.take()) void this.runQuickPass(text);
            }, wait);
            return () => clearTimeout(timer);
        });
    }

    /**
     * The arrow keys and Enter of the input while rows are on screen: the
     * strip above a conversation (arrows pick a row, Enter opens it) or the
     * results of a new question (-1, the text itself, is part of the cycle:
     * back to asking). True when the key was used up; false leaves Enter to
     * send the text.
     */
    handleKeydown(event: KeyboardEvent, draft: string, pick: PickActions): boolean {
        const playPicked = event.key === 'Enter' && (event.metaKey || event.ctrlKey);
        const arrow = event.key === 'ArrowDown' || event.key === 'ArrowUp';
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const results = this.shownResults ?? [];
        // A multi-line draft keeps the arrow keys for moving the caret.
        const usable = !event.isComposing && !draft.includes('\n');
        if (this.stripShown && usable) {
            if (arrow) {
                event.preventDefault();
                const next = this.stripActive + step;
                this.stripActive =
                    next < -1
                        ? this.stripRows.length - 1
                        : next >= this.stripRows.length
                          ? -1
                          : next;
                document.getElementById(stripOptionId(this.stripActive))?.scrollIntoView({
                    block: 'nearest',
                });
                return true;
            }
            if (event.key === 'Enter' && !event.shiftKey && this.stripActive >= 0) {
                event.preventDefault();
                const item = this.stripRows[this.stripActive];
                if (item) (playPicked ? pick.play : pick.open)(item, this.stripText);
                return true;
            }
        }
        if (this.searching && results.length > 0 && usable) {
            if (arrow) {
                event.preventDefault();
                const next = this.activeResult + step;
                this.activeResult =
                    next < -1 ? results.length - 1 : next >= results.length ? -1 : next;
                document.getElementById(resultOptionId(this.activeResult))?.scrollIntoView({
                    block: 'nearest',
                });
                return true;
            }
            // Only while the list on screen is the list for this text: a pick
            // must not open a row that was swapped underneath it.
            if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                this.activeResult >= 0 &&
                this.resultsFor === this.resultsKey
            ) {
                event.preventDefault();
                const item = results[this.activeResult];
                if (item) (playPicked ? pick.play : pick.open)(item);
                return true;
            }
        }
        return false;
    }

    /** Escape hides the strip for the text typed so far. */
    hideStrip(): void {
        this.stripHiddenFor = this.stripText;
        this.stripActive = -1;
    }

    /**
     * The short answer for the text typed so far: one read-only round, not
     * stored, thrown away when the text changes. A failure just leaves the
     * results; a refusal (daily limit, assistant unavailable) turns it off.
     */
    private async runQuickPass(text: string): Promise<void> {
        this.quickController?.abort();
        const controller = new AbortController();
        this.quickController = controller;
        this.quickTriedFor = text;
        this.quick = { status: 'loading', partial: '' };
        let partial = '';
        try {
            await aiApi.sendAssistantMessageStream(
                { message: text, ui: false, origin: 'typed', surface: 'home_quick' },
                {
                    onStatus: (status) => {
                        // A new model round: earlier text was a preamble.
                        if (status.phase === 'model') partial = '';
                    },
                    onText: (delta) => {
                        if (this.quickFor !== text) return;
                        partial += delta;
                        this.quick = { status: 'loading', partial };
                    },
                    onDone: (done) => {
                        const answer = {
                            text: done.response.trim(),
                            recommendedMovies: done.recommendedMovies ?? [],
                        };
                        if (!answer.text) {
                            if (this.quickFor === text) this.quick = { status: 'idle' };
                            return;
                        }
                        this.quickCache.set(text, answer);
                        this.quickPauseMs = QUICK_PAUSE_MS;
                        if (this.quickFor === text) this.quick = { status: 'done', answer };
                    },
                    onError: (err) => {
                        if (err.status !== undefined && QUICK_REFUSAL_STATUSES.has(err.status)) {
                            this.quickOff = true;
                        }
                        if (this.quickFor === text) this.quick = { status: 'idle' };
                    },
                },
                controller.signal,
            );
        } catch {
            if (this.quickFor === text && !controller.signal.aborted) {
                this.quick = { status: 'idle' };
            }
        } finally {
            if (this.quickController === controller) this.quickController = null;
            // The stream closed without an answer or an error: not "loading" for ever.
            if (
                this.quickFor === text &&
                !controller.signal.aborted &&
                this.quick.status === 'loading'
            ) {
                this.quick = { status: 'idle' };
            }
        }
    }
}

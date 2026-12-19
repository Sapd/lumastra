// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the homepage box does while the user types, before Enter: the library
 * and guide search (results, filter, keyboard pick) and the quick answer after
 * a pause. In a running conversation a draft that looks like a title lookup is
 * searched too, and its results take the place of the thread while it is typed. Runes state and
 * the effects that feed it; the pure rules live in box-search.ts.
 *
 * Create it while the component initialises: the constructor registers the
 * effects. The inputs come in as getters so every read stays reactive.
 */

import { untrack } from 'svelte';
import * as aiApi from '$lib/api/ai';
import * as contentApi from '$lib/api/content';
import type { SearchResultItem } from '$lib/api/content';
import * as userApi from '$lib/api/user';
import type { AvailableCategories } from '$lib/types/search';
import { parseSearchOperators } from '$lib/utils/search/query-parser';
import {
    displayCategoriesFor,
    loadAvailableCategories,
    searchableCategoryKeys,
} from '$lib/utils/search/searchable-categories';
import { searchEpisodeNumbers } from '$lib/api/episode-numbers';
import { searchPrograms, groupProgramAirings } from '$lib/api/livetv-playback';
import type { GroupedProgramSearchResult } from '$lib/schemas/livetv';
import { HTTP_TOO_MANY_REQUESTS } from './assistant-chat.svelte.js';
import {
    CATEGORY_OF_FILTER,
    DESCRIPTION_CATEGORIES,
    DESCRIPTION_EXTRA_LIMIT,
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
    filterOfCategories,
    isBroaderMatch,
    libraryFirst,
    searchTypesFor,
} from './box-search';

import { loadTitleStatus, statusSubject, type TitleStatus } from './box-status';

export const RESULTS_ID = 'home-assistant-results';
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
    /**
     * The categories the user picked (several at once, like the ⌘F overlay's
     * chips); an empty list is "All" picked on purpose; null follows the text
     * (see filterFromText).
     */
    chosenCategories = $state<string[] | null>(null);
    /** The descriptions toggle: also match descriptions (default: the user's setting). */
    fulltext = $state(false);
    /** The description pass of the current text is still running. */
    descriptionsLoading = $state(false);
    /** What /api/search/available-categories said; null until it is loaded. */
    availableCategories = $state<AvailableCategories | null>(null);
    searchLoading = $state(false);
    /** The result the arrow keys picked; -1 is none (Enter asks the assistant). */
    activeResult = $state(-1);
    quick = $state<QuickState>({ status: 'idle' });
    /** Off for this page after the assistant said it cannot answer (limit, unavailable). */
    quickOff = $state(false);

    /** Escape hid the results over a conversation for this text; typing on shows them again. */
    hiddenFor = $state('');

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
     * The text being searched: what is typed into a NEW question, and during a
     * conversation a draft that looks like a title lookup (anything else is a
     * follow-up, not a search). Escape hides the results of a text for good.
     */
    readonly searchText = $derived.by(() => {
        if (!this.inputs.isOpen() || this.inputs.waiting()) return '';
        const text = this.inputs.draft().trim();
        if (this.inputs.messageCount() === 0) return text;
        return text.length >= MIN_SEARCH_LENGTH && looksLikeLookup(text) && this.hiddenFor !== text
            ? text
            : '';
    });
    readonly searching = $derived(this.searchText.length >= MIN_SEARCH_LENGTH);
    /** A conversation is on screen: the results stand in for the thread, and no quick answer is asked. */
    readonly overConversation = $derived.by(() => this.searching && this.inputs.messageCount() > 0);
    /** The search operators in the text (`year:`, `rating:`, `genre:`, `-term`) and the plain rest. */
    readonly operators = $derived(parseSearchOperators(this.searchText));
    /** Year, rating or genre narrow the catalog only: books, requests and the guide have none. */
    readonly hasCatalogFilters = $derived(
        this.operators.yearMin !== undefined ||
            this.operators.yearMax !== undefined ||
            this.operators.ratingMin !== undefined ||
            (this.operators.genres?.length ?? 0) > 0,
    );
    /**
     * The categories searched: what the user picked, else what the text asks
     * for ("Folge 3" → episodes), else none (every category).
     */
    readonly categories = $derived.by<string[]>(() => {
        if (this.chosenCategories) return this.chosenCategories;
        const hint = filterFromText(this.searchText, this.inputs.hasLiveTv());
        return hint && hint !== 'all' ? [CATEGORY_OF_FILTER[hint]] : [];
    });
    /** The categories with a chip: the core catalog, and what this user's install has. */
    readonly searchableKeys = $derived.by(() =>
        searchableCategoryKeys(this.availableCategories, this.inputs.hasLiveTv()),
    );
    readonly displayCategories = $derived(displayCategoriesFor(this.searchableKeys));
    /**
     * On screen: the last results, kept while the next ones load (no flicker).
     * Under "All" a series is not buried under its own episodes, and description
     * matches follow the title matches.
     */
    readonly grouped = $derived.by(() => {
        if (!this.searching || !this.searchResults) return null;
        if (this.categories.length > 0) return { items: this.searchResults, hiddenEpisodes: 0 };
        const primary = this.searchResults.filter((item) => !isBroaderMatch(item));
        const broader = this.searchResults.filter(isBroaderMatch).slice(0, DESCRIPTION_EXTRA_LIMIT);
        const titles = groupEpisodes(primary, SEARCH_RESULT_LIMIT);
        return { items: [...titles.items, ...broader], hiddenEpisodes: titles.hiddenEpisodes };
    });
    /** Library titles first, titles it lacks last (their own heading in the list). */
    readonly shownResults = $derived(this.grouped ? libraryFirst(this.grouped.items) : null);
    /** What `resultsFor` reads when the results on screen are those of this text and categories. */
    readonly resultsKey = $derived(this.keyFor(this.categories, this.searchText));
    /** The results of exactly this text: what the quick pass decides on. */
    readonly exactResults = $derived(
        this.searching && this.resultsFor === this.searchText ? this.searchResults : null,
    );
    readonly questions = $derived(instantQuestions(this.shownResults ?? []));
    /**
     * The title the status line is about: a bare title (no quick answer) whose
     * results are those of this text, in a new question, not over a conversation.
     */
    readonly statusItem = $derived(
        this.searching && !this.overConversation && this.exactResults
            ? statusSubject(this.searchText, this.shownResults)
            : null,
    );
    /** The line of the top title: null while it loads, or when nothing useful is known. */
    titleStatus = $state<TitleStatus | null>(null);
    /** The line is on its way: its place is held so the list does not move when it arrives. */
    statusPending = $state(false);
    /** Lines by library id for this session; null: looked up, nothing to say. */
    // Not reactive on purpose: the effect that reads it must not rerun on a write.
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    private readonly statusCache = new Map<string, TitleStatus | null>();

    private keyFor(categories: readonly string[], text: string): string {
        return categories.length === 0 ? text : `${[...categories].sort().join('+')}:${text}`;
    }

    constructor(inputs: SearchInputs) {
        this.inputs = inputs;

        $effect(() => () => this.quickController?.abort());

        // An emptied input forgets Escape: the same text typed again shows its results.
        $effect(() => {
            if (!this.inputs.draft().trim()) this.hiddenFor = '';
        });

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
                this.descriptionsLoading = false;
                return;
            }
            const categories = this.categories;
            const narrowed = categories.length > 0;
            const filter = filterOfCategories(categories);
            const operators = this.operators;
            const catalogOnly = this.hasCatalogFilters;
            const fulltext = this.fulltext;
            const hasLiveTv = this.inputs.hasLiveTv();
            // The operators are not part of the text that is looked up; year,
            // rating and genre leave only movies and series to look in.
            const parsed = parseSearchText(operators.query || text, filter);
            const numbered = parsed.season !== undefined || parsed.episode !== undefined;
            const libraryCategories = catalogOnly
                ? narrowed
                    ? categories.filter((key) => key === 'movie' || key === 'tv')
                    : ['movie', 'tv']
                : categories.filter((key) => key !== 'livetv_program');
            const withLibrary = narrowed || catalogOnly ? libraryCategories.length > 0 : true;
            const withGuide =
                hasLiveTv && !catalogOnly && (!narrowed || categories.includes('livetv_program'));
            const types = searchTypesFor(libraryCategories);
            const limit =
                !narrowed && !catalogOnly
                    ? SEARCH_FETCH_LIMIT
                    : numbered
                      ? NUMBERED_EPISODE_LIMIT
                      : FILTERED_RESULT_LIMIT;
            const descriptionCategories = (
                narrowed || catalogOnly
                    ? libraryCategories
                    : ['movie', 'tv', 'episode', 'audiobook']
            ).filter((key) => DESCRIPTION_CATEGORIES.has(key));
            const withDescriptions = fulltext && withLibrary && descriptionCategories.length > 0;
            const controller = new AbortController();
            const timer = setTimeout(async () => {
                this.searchLoading = true;
                this.descriptionsLoading = withDescriptions;
                const [library, guide, episodeNumbers, descriptions] = await Promise.all([
                    withLibrary
                        ? contentApi
                              .search(parsed.query || '*', {
                                  limit,
                                  types,
                                  operators,
                                  signal: controller.signal,
                              })
                              .catch(() => null)
                        : Promise.resolve({ data: { items: [] } }),
                    withGuide
                        ? searchPrograms(operators.query || text, 30).catch(() => null)
                        : Promise.resolve(null),
                    // Season and episode numbers, for "Folge 8" and the row labels.
                    filter === 'episode'
                        ? searchEpisodeNumbers(parsed.query, {
                              limit: NUMBERED_EPISODE_LIMIT,
                              signal: controller.signal,
                          }).catch(() => null)
                        : Promise.resolve(null),
                    // The description pass: matches on the description or a keyword,
                    // which the title search does not find.
                    withDescriptions
                        ? contentApi
                              .search(parsed.query || '*', {
                                  limit,
                                  types: searchTypesFor(descriptionCategories),
                                  operators,
                                  fulltext: true,
                                  signal: controller.signal,
                              })
                              .catch(() => null)
                        : Promise.resolve(null),
                ]);
                if (controller.signal.aborted) return;
                this.activeResult = -1;
                const fetched = library?.data?.items
                    ? withEpisodeNumbers(library.data.items, episodeNumbers?.data?.items ?? [])
                    : undefined;
                const ranked = fetched
                    ? rankNumberedEpisodes(fetched, parsed).slice(0, limit)
                    : undefined;
                // Title matches stay where they are; description-only matches follow.
                const known = (ranked ?? []).map((item) => item.id);
                const extras = (descriptions?.data?.items ?? [])
                    .filter((item) => !known.includes(item.id))
                    .sort((a, b) => Number(isBroaderMatch(a)) - Number(isBroaderMatch(b)));
                const items = ranked ? [...ranked, ...extras] : undefined;
                this.searchResults = items ?? [];
                // A failed search is not "nothing matches": leave it undecided, so
                // the quick pass does not take it for a title missing from the library.
                // A narrowed list says nothing about the rest of the library either.
                this.resultsFor = items ? this.keyFor(categories, text) : '';
                this.programResults = guide?.data
                    ? groupProgramAirings(guide.data.items).slice(
                          0,
                          narrowed ? PROGRAM_FILTER_LIMIT : PROGRAM_RESULT_LIMIT,
                      )
                    : [];
                this.searchLoading = false;
                this.descriptionsLoading = false;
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
            // Only for a new question: asking the model for every lookup in a conversation costs a call each.
            const text = this.searching && !this.overConversation ? this.searchText : '';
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

        // The status line of the top title: one lookup per title, after the same
        // pause as the search, dropped when the text changes (see box-status.ts).
        $effect(() => {
            const item = this.statusItem;
            const key = item?.catalogId ?? null;
            if (!item || !key) {
                this.titleStatus = null;
                this.statusPending = false;
                return;
            }
            if (this.statusCache.has(key)) {
                this.titleStatus = this.statusCache.get(key) ?? null;
                this.statusPending = false;
                return;
            }
            this.titleStatus = null;
            this.statusPending = true;
            const controller = new AbortController();
            const timer = setTimeout(async () => {
                const status = await loadTitleStatus(item, controller.signal);
                if (controller.signal.aborted) return;
                this.statusCache.set(key, status);
                this.titleStatus = status;
                this.statusPending = false;
            }, SEARCH_DEBOUNCE_MS);
            return () => {
                clearTimeout(timer);
                controller.abort();
            };
        });
    }

    /**
     * The arrow keys and Enter of the input while results are on screen (arrows
     * pick a row, Enter opens it; -1, the text itself, is part of the cycle:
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

    private preferenceLoaded = false;
    private preferenceSave: Promise<void> = Promise.resolve();

    /**
     * When the panel opens: which categories this install can search, and the
     * user's "Full-text search by default" setting (read once; a toggle in
     * the box wins from then on).
     */
    async loadOnOpen(): Promise<void> {
        void loadAvailableCategories().then((available) => {
            if (available) this.availableCategories = available;
        });
        if (this.preferenceLoaded) return;
        try {
            const { data } = await userApi.getSearchPreference();
            if (!this.preferenceLoaded && typeof data?.fulltextSearch === 'boolean') {
                this.fulltext = data.fulltextSearch;
            }
        } catch (error) {
            console.warn('Failed to load search preference:', error);
        }
        this.preferenceLoaded = true;
    }

    /** The descriptions toggle: search descriptions too, and remember the choice like the ⌘F search did. */
    toggleFulltext(): void {
        this.preferenceLoaded = true;
        this.fulltext = !this.fulltext;
        const value = this.fulltext;
        this.preferenceSave = this.preferenceSave.then(async () => {
            try {
                await userApi.updateSearchPreference({ fulltextSearch: value });
            } catch (error) {
                console.warn('Failed to save search preference:', error);
            }
        });
    }

    /** A chip: categories combine (Movies + Series searches both). */
    toggleCategory(key: string): void {
        const current = this.categories;
        this.chosenCategories = current.includes(key)
            ? current.filter((value) => value !== key)
            : [...current, key];
    }

    /** "All": every category, even when the text asks for one. */
    clearCategories(): void {
        this.chosenCategories = [];
    }

    /** Escape over a conversation: the thread comes back, the text stays. */
    hideResults(): void {
        this.hiddenFor = this.inputs.draft().trim();
        this.activeResult = -1;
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

<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  What the homepage box shows while the user types, before Enter: a short AI
  answer (when the pause asked for one), questions about the top result, and
  the library and TV guide results. Presentation only: HomeAssistantBox owns
  the searching, the quick pass and the keyboard.
-->
<script lang="ts">
    import { Icon, Sparkles, MagnifyingGlass, ChevronRight } from 'svelte-hero-icons';
    import SearchFilterBar from '$lib/components/search/SearchFilterBar.svelte';
    import { getSearchCategory, type SearchCategory } from '$lib/constants/search-categories';
    import * as m from '$lib/paraglide/messages.js';
    import type { SearchResultItem } from '$lib/api/content';
    import type { GroupedProgramSearchResult } from '$lib/schemas/livetv';
    import type { RecommendedMovie } from '$lib/types/assistant';
    import { buildSubtitle, transformSearchItem } from '$lib/utils/search/transformers';
    import ProgramSearchResults from '$lib/components/livetv/ProgramSearchResults.svelte';
    import {
        parseMarkdownLinks,
        linkifyTitles,
        resolveMovieByRef,
    } from '$lib/utils/assistant-utils';
    import { sanitizeAssistantHtml } from '$lib/components/ai-assistant/assistant-sanitize';
    import { episodeLabel, type QuickState, type SearchFilter } from './box-search';

    interface Props {
        query: string;
        /** null while the first search for this text is on its way. */
        results: readonly SearchResultItem[] | null;
        programs: readonly GroupedProgramSearchResult[];
        loading: boolean;
        /** The results on screen are those of `query` (not the previous text's). */
        settled: boolean;
        filter: SearchFilter;
        filters: readonly SearchFilter[];
        /** Episodes left out under "All" (more than two of one series). */
        hiddenEpisodes: number;
        onfilter: (filter: SearchFilter) => void;
        quick: QuickState;
        questions: readonly string[];
        activeIndex: number;
        chatbotName: string;
        listboxId: string;
        optionId: (index: number) => string;
        onopen: (item: SearchResultItem) => void;
        onask: (text: string) => void;
        onthink: () => void;
        onall: () => void;
        onmovieclick: (detail: { movie: RecommendedMovie }) => void;
    }

    let {
        query,
        results,
        programs,
        loading,
        settled,
        filter,
        filters,
        hiddenEpisodes,
        onfilter,
        quick,
        questions,
        activeIndex,
        chatbotName,
        listboxId,
        optionId,
        onopen,
        onask,
        onthink,
        onall,
        onmovieclick,
    }: Props = $props();

    const answerHtml = $derived(
        quick.status === 'done'
            ? sanitizeAssistantHtml(
                  linkifyTitles(parseMarkdownLinks(quick.answer.text), [
                      ...quick.answer.recommendedMovies,
                  ]),
              )
            : '',
    );

    const rows = $derived(
        (results ?? []).map((item) => {
            const ui = transformSearchItem(item, query);
            // The main subtitle names the series and numbers when it knows both;
            // otherwise the numbers alone still tell the episodes apart.
            const subtitle = buildSubtitle(item) || episodeLabel(item);
            return { item, image: ui.image, subtitle };
        }),
    );

    /**
     * The box's filters as the search overlay's categories, so both show the
     * same chips (icon, colour, label).
     */
    const CATEGORY_OF: Record<Exclude<SearchFilter, 'all'>, string> = {
        series: 'tv',
        episode: 'episode',
        movie: 'movie',
        music: 'music',
        tv: 'livetv_program',
    };
    const FILTER_OF: Record<string, SearchFilter> = Object.fromEntries(
        Object.entries(CATEGORY_OF).map(([box, key]) => [key, box as SearchFilter]),
    );

    const categories = $derived(
        filters
            .filter((value): value is Exclude<SearchFilter, 'all'> => value !== 'all')
            .map((value) => getSearchCategory(CATEGORY_OF[value]))
            .filter((cat): cat is SearchCategory => cat !== undefined),
    );
    const selectedCategories = $derived(new Set(filter === 'all' ? [] : [CATEGORY_OF[filter]]));

    function toggleCategory(key: string): void {
        const next = FILTER_OF[key];
        if (!next) return;
        onfilter(next === filter ? 'all' : next);
    }

    function onAnswerClick(event: MouseEvent): void {
        const link = (event.target as HTMLElement).closest(
            'a[data-internal-link]',
        ) as HTMLAnchorElement | null;
        if (!link || quick.status !== 'done') return;
        event.preventDefault();
        if (link.dataset.internalLink !== 'modal') return;
        const movies = [...quick.answer.recommendedMovies];
        const ref = link.dataset.ref;
        const movie = ref
            ? resolveMovieByRef(movies, ref)
            : movies[Number(link.dataset.movieIndex)];
        if (movie) onmovieclick({ movie });
    }
</script>

<div class="box-search" data-testid="home-assistant-search">
    {#if quick.status !== 'idle'}
        <section
            class="quick"
            aria-label={m.home_search_quick_label()}
            aria-busy={quick.status === 'loading'}
            data-testid="home-assistant-quick">
            <Icon
                src={Sparkles}
                class="w-4 h-4 text-primary-400 shrink-0 mt-0.5"
                aria-hidden="true" />
            <div class="min-w-0 flex-1">
                {#if quick.status === 'loading'}
                    {#if quick.partial}
                        <!-- Not announced token by token; the finished answer is. -->
                        <p class="whitespace-pre-wrap break-words" aria-hidden="true">
                            {quick.partial}
                        </p>
                    {:else}
                        <p class="text-surface-400 flex items-center gap-2">
                            <span class="thinking-dot" aria-hidden="true"></span>
                            {m.home_search_quick_loading()}
                        </p>
                    {/if}
                {:else}
                    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                    <div
                        class="prose prose-invert prose-sm max-w-none"
                        aria-live="polite"
                        onclick={onAnswerClick}>
                        <!-- Sanitised by sanitizeAssistantHtml, like every assistant answer. -->
                        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                        <p>{@html answerHtml}</p>
                    </div>
                    <button
                        type="button"
                        class="think"
                        data-testid="home-assistant-think"
                        onclick={onthink}>
                        {m.home_search_think()}
                    </button>
                {/if}
            </div>
        </section>
    {/if}

    {#if questions.length > 0}
        <div
            class="questions"
            role="group"
            aria-label={m.home_search_questions()}
            data-testid="home-assistant-questions">
            {#each questions as question (question)}
                <button type="button" class="question" onclick={() => onask(question)}>
                    {question}
                </button>
            {/each}
        </div>
    {/if}

    <div class="filters" data-testid="home-assistant-filters">
        <SearchFilterBar
            inset={false}
            selectedCategoryFilters={selectedCategories}
            displayCategories={categories}
            ontoggleFilter={toggleCategory}
            onclearAll={() => onfilter('all')} />
    </div>

    {#if rows.length > 0}
        <h3 class="heading">{m.home_search_results()}</h3>
        <ul
            id={listboxId}
            class="results"
            role="listbox"
            aria-label={m.home_search_results()}
            data-testid="home-assistant-results">
            {#each rows as row, index (row.item.type + row.item.id)}
                <!-- Keyboard users pick options from the input (combobox, aria-activedescendant). -->
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <li
                    id={optionId(index)}
                    role="option"
                    aria-selected={index === activeIndex}
                    class="result"
                    class:active={index === activeIndex}
                    onclick={() => onopen(row.item)}>
                    {#if row.image}
                        <img class="thumb" src={row.image} alt="" loading="lazy" />
                    {:else}
                        <span class="thumb thumb-empty" aria-hidden="true"></span>
                    {/if}
                    <span class="min-w-0 flex-1">
                        <span class="block truncate font-medium">{row.item.title}</span>
                        {#if row.subtitle}
                            <span class="block truncate text-xs text-surface-400">
                                {row.subtitle}
                            </span>
                        {/if}
                    </span>
                    <Icon src={ChevronRight} class="chevron h-4 w-4" aria-hidden="true" />
                </li>
            {/each}
        </ul>
        {#if hiddenEpisodes > 0}
            <button
                type="button"
                class="more-episodes"
                data-testid="home-assistant-more-episodes"
                onclick={() => onfilter('episode')}>
                {m.home_search_more_episodes({ count: hiddenEpisodes })}
            </button>
        {/if}
    {:else if settled && !loading && programs.length === 0}
        <p class="text-surface-400 text-sm" data-testid="home-assistant-no-results">
            {m.home_search_none({ name: chatbotName })}
        </p>
    {/if}

    {#if programs.length > 0}
        <h3 class="heading">{m.home_search_guide()}</h3>
        <ProgramSearchResults results={[...programs]} {query} loading={false} />
    {/if}

    <div class="footer">
        <span class="hint">{m.home_search_enter_hint({ name: chatbotName })}</span>
        <button type="button" class="all" onclick={onall} data-testid="home-assistant-all">
            <Icon src={MagnifyingGlass} class="w-4 h-4" aria-hidden="true" />
            {m.home_search_more()}
        </button>
    </div>
</div>

<style>
    .box-search {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
    }

    .quick {
        display: flex;
        gap: 0.625rem;
        padding: 0.75rem 0.875rem;
        border-radius: 0.75rem;
        border: 1px solid rgb(var(--color-primary-500-rgb, 99 102 241) / 0.35);
        background: rgb(var(--color-primary-500-rgb, 99 102 241) / 0.08);
        font-size: 0.875rem;
    }

    .quick :global(.prose p) {
        margin: 0;
    }

    .think {
        margin-top: 0.375rem;
        font-size: 0.8125rem;
        color: var(--color-primary-300);
    }

    .think:hover {
        text-decoration: underline;
    }

    .questions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.375rem;
    }

    .question {
        height: 2rem;
        padding: 0 0.75rem;
        border-radius: 9999px;
        border: 1px solid var(--color-surface-600);
        background: rgb(var(--color-surface-800-rgb) / 0.6);
        font-size: 0.875rem;
        white-space: nowrap;
    }

    .question:hover {
        border-color: var(--color-primary-500);
    }

    .filters {
        min-width: 0;
    }

    .more-episodes {
        align-self: flex-start;
        font-size: 0.8125rem;
        color: var(--color-primary-300);
        padding-left: 0.5rem;
    }

    .more-episodes:hover {
        text-decoration: underline;
    }

    /* Headings, rows and chips match the search overlay (SearchEmptyState,
       SearchResultRow, SearchFilterBar), in the box's compact size. */
    .heading {
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--color-surface-300);
        margin-bottom: -0.25rem;
    }

    .results {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
    }

    .result {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.5rem 0.625rem;
        border-radius: 0.75rem;
        border: 1px solid rgb(255 255 255 / 0.05);
        background: rgb(255 255 255 / 0.025);
        cursor: pointer;
        transition: background-color 150ms ease;
    }

    /* Hover is visual only: the picked row (Enter opens it) moves with the
       arrow keys alone, so a mouse resting where the list appears cannot
       turn Enter from "ask" into "open". */
    .result:hover {
        background: rgb(255 255 255 / 0.045);
    }

    .result.active {
        background: rgb(99 102 241 / 0.16);
        border-color: rgb(129 140 248 / 0.45);
    }

    .result :global(.chevron) {
        flex: none;
        color: var(--color-surface-400);
    }

    .thumb {
        width: 2.5rem;
        height: 3.75rem;
        flex: none;
        border-radius: 0.375rem;
        object-fit: cover;
        background: rgb(255 255 255 / 0.05);
    }

    @media (prefers-reduced-motion: reduce) {
        .result {
            transition: none;
        }
    }

    .footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        font-size: 0.75rem;
        color: var(--color-surface-400);
    }

    .all {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        color: var(--color-primary-300);
    }

    .all:hover {
        text-decoration: underline;
    }

    .thinking-dot {
        width: 0.5rem;
        height: 0.5rem;
        border-radius: 9999px;
        background: var(--color-primary-400);
        animation: pulse 1.2s ease-in-out infinite;
    }

    @keyframes pulse {
        50% {
            opacity: 0.3;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .thinking-dot {
            animation: none;
        }
    }
</style>

<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  What the homepage box shows while the user types, before Enter: a short AI
  answer (when the pause asked for one), questions about the top result, and
  the library and TV guide results. Presentation only: HomeAssistantBox owns
  the searching, the quick pass and the keyboard. It is the panel's only
  content while a new question is typed, in the panel's one scroll
  area. `compact` (a phone): no question chips and the filters in one sideways
  row, so the first result starts near the top of the sheet.
-->
<script lang="ts">
    import { Icon, Sparkles } from 'svelte-hero-icons';
    import { dragScroll } from '$lib/actions/drag-scroll';
    import SearchFilterBar from '$lib/components/search/SearchFilterBar.svelte';
    import SearchOperatorsBar from '$lib/components/search/SearchOperatorsBar.svelte';
    import type { SearchCategory } from '$lib/constants/search-categories';
    import type { SearchOperators } from '$lib/utils/search/query-parser';
    import * as m from '$lib/paraglide/messages.js';
    import type { SearchResultItem } from '$lib/api/content';
    import type { GroupedProgramSearchResult } from '$lib/schemas/livetv';
    import type { RecommendedMovie } from '$lib/types/assistant';
    import ProgramSearchResults from '$lib/components/livetv/ProgramSearchResults.svelte';
    import {
        parseMarkdownLinks,
        linkifyTitles,
        resolveMovieByRef,
    } from '$lib/utils/assistant-utils';
    import { sanitizeAssistantHtml } from '$lib/components/ai-assistant/assistant-sanitize';
    import BoxResultRow from './BoxResultRow.svelte';
    import BoxAnswer from './BoxAnswer.svelte';
    import { plainAnswerText } from './box-answer';
    import { isMissingFromLibrary, type QuickState } from './box-search';
    import type { TitleStatus } from './box-status';

    interface Props {
        query: string;
        /** null while the first search for this text is on its way. */
        results: readonly SearchResultItem[] | null;
        programs: readonly GroupedProgramSearchResult[];
        loading: boolean;
        /** The results on screen are those of `query` (not the previous text's). */
        settled: boolean;
        /** The chips: every category this user can search. */
        displayCategories: readonly SearchCategory[];
        /** The categories searched (several at once); none: all. */
        selectedCategories: ReadonlySet<string>;
        /** The operators in the text (year, rating, genre, exclusions) and its plain rest. */
        operators: SearchOperators;
        /** Year, rating or genre limit the search to movies and series. */
        catalogOnly?: boolean;
        /** Episodes left out under "All" (more than two of one series). */
        hiddenEpisodes: number;
        ontogglefilter: (key: string) => void;
        onclearfilters: () => void;
        /** Show only the episodes ("N more episodes"). */
        onepisodes: () => void;
        quick: QuickState;
        questions: readonly string[];
        /** One line about the top title from the user's own data; null: none (yet). */
        status?: TitleStatus | null;
        /** The line is on its way: its row is held empty so the list does not move. */
        statusPending?: boolean;
        onstatus?: () => void;
        activeIndex: number;
        chatbotName: string;
        /** False: library search only; no quick answer, no questions, no "ask" wording. */
        aiEnabled?: boolean;
        listboxId: string;
        optionId: (index: number) => string;
        onopen: (item: SearchResultItem) => void;
        onplay: (item: SearchResultItem) => void;
        ondrill?: (item: SearchResultItem) => void;
        onask: (text: string) => void;
        onthink: () => void;
        onmovieclick: (detail: { movie: RecommendedMovie }) => void;
        /** A phone: the room is short while the keyboard is up. */
        compact?: boolean;
    }

    let {
        query,
        results,
        programs,
        loading,
        settled,
        displayCategories,
        selectedCategories,
        operators,
        catalogOnly = false,
        hiddenEpisodes,
        ontogglefilter,
        onclearfilters,
        onepisodes,
        quick,
        questions,
        status = null,
        statusPending = false,
        onstatus,
        activeIndex,
        chatbotName,
        aiEnabled = true,
        listboxId,
        optionId,
        onopen,
        onplay,
        ondrill,
        onask,
        onthink,
        onmovieclick,
        compact = false,
    }: Props = $props();

    const rows = $derived(results ?? []);
    // The state orders library titles first, so the missing ones are the tail
    // and the keyboard index of a row is its position in `rows`.
    const libraryRows = $derived(rows.filter((item) => !isMissingFromLibrary(item)));
    const missingRows = $derived(rows.filter(isMissingFromLibrary));

    const answerHtml = $derived(
        quick.status === 'done'
            ? sanitizeAssistantHtml(
                  linkifyTitles(parseMarkdownLinks(quick.answer.text), [
                      ...quick.answer.recommendedMovies,
                  ]),
              )
            : '',
    );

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
    <!-- Always mounted, empty until the answer is complete: a region that is
         inserted already filled is not reliably announced. -->
    <div class="sr-only" role="status" aria-live="polite" data-testid="home-assistant-quick-live">
        {quick.status === 'done' ? plainAnswerText(quick.answer.text) : ''}
    </div>
    {#if aiEnabled && quick.status !== 'idle'}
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
                        <!-- Titles turn into links as they arrive, like the thread's answer. -->
                        <div aria-hidden="true">
                            <BoxAnswer content={quick.partial} streaming />
                        </div>
                    {:else}
                        <p class="text-surface-400 flex items-center gap-2">
                            <span class="thinking-dot" aria-hidden="true"></span>
                            {m.home_search_quick_loading()}
                        </p>
                    {/if}
                {:else}
                    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                    <div class="prose prose-invert prose-sm max-w-none" onclick={onAnswerClick}>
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

    {#if aiEnabled && questions.length > 0 && !compact}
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

    {#if status || statusPending}
        <!-- The row is there while the line loads, so the list below stays put. -->
        <div class="status-row" data-testid="home-assistant-status-row">
            {#if status}
                <button
                    type="button"
                    class="status"
                    data-testid="home-assistant-status"
                    onclick={() => onstatus?.()}>
                    {status.text}
                </button>
            {/if}
        </div>
    {/if}

    <div class="filters" class:compact data-testid="home-assistant-filters" use:dragScroll>
        <SearchFilterBar
            inset={false}
            selectedCategoryFilters={selectedCategories}
            {displayCategories}
            ontoggleFilter={ontogglefilter}
            onclearAll={onclearfilters} />
    </div>
    <SearchOperatorsBar parsedOperators={operators} />
    {#if catalogOnly}
        <p class="text-xs text-surface-300" data-testid="home-assistant-catalog-scope">
            {m.search_catalog_filters_scope()}
        </p>
    {/if}

    {#if rows.length > 0}
        <!-- One listbox (the input's aria-controls), the titles the library
             lacks in their own labelled group after the ones it has. -->
        <div
            id={listboxId}
            class="result-groups"
            role="listbox"
            aria-label={m.home_search_results()}
            data-testid="home-assistant-results">
            {#if libraryRows.length > 0}
                <div role="group" aria-labelledby="{listboxId}-library">
                    <h3 id="{listboxId}-library" class="heading">{m.home_search_results()}</h3>
                    <ul class="results" role="presentation">
                        {#each libraryRows as item, index (item.type + item.id)}
                            <BoxResultRow
                                {item}
                                query={operators.query || query}
                                id={optionId(index)}
                                active={index === activeIndex}
                                {onopen}
                                {onplay}
                                {ondrill} />
                        {/each}
                    </ul>
                </div>
            {/if}
            {#if missingRows.length > 0}
                <div
                    role="group"
                    aria-labelledby="{listboxId}-missing"
                    data-testid="home-assistant-results-missing">
                    <h3 id="{listboxId}-missing" class="heading">
                        {m.home_search_results_missing()}
                    </h3>
                    <ul class="results" role="presentation">
                        {#each missingRows as item, index (item.type + item.id)}
                            <BoxResultRow
                                {item}
                                query={operators.query || query}
                                id={optionId(libraryRows.length + index)}
                                active={libraryRows.length + index === activeIndex}
                                {onopen}
                                {onplay}
                                {ondrill} />
                        {/each}
                    </ul>
                </div>
            {/if}
        </div>
        {#if hiddenEpisodes > 0}
            <button
                type="button"
                class="more-episodes"
                data-testid="home-assistant-more-episodes"
                onclick={onepisodes}>
                {m.home_search_more_episodes({ count: hiddenEpisodes })}
            </button>
        {/if}
    {:else if settled && !loading && programs.length === 0 && quick.status === 'idle'}
        <!-- Not next to a quick answer: it may be the very thing the answer found. -->
        <p class="text-surface-400 text-sm" data-testid="home-assistant-no-results">
            {aiEnabled ? m.home_search_none({ name: chatbotName }) : m.home_searchonly_none()}
        </p>
    {/if}

    {#if programs.length > 0}
        <h3 class="heading">{m.home_search_guide()}</h3>
        <ProgramSearchResults results={[...programs]} {query} loading={false} />
    {/if}

    <div class="footer">
        <span class="hint">
            {aiEnabled
                ? m.home_search_enter_hint({ name: chatbotName })
                : m.home_searchonly_enter_hint()}
        </span>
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
        min-height: 2rem;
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

    .status-row {
        min-height: 1.5rem;
    }

    .status {
        font-size: 0.8125rem;
        color: var(--color-surface-300);
        text-align: left;
        animation: status-in 0.2s ease-out;
    }

    .status:hover {
        color: var(--color-primary-300);
        text-decoration: underline;
    }

    @keyframes status-in {
        from {
            opacity: 0;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .status {
            animation: none;
        }
    }

    /* One step larger on the largest screens. */
    @media (min-width: 1920px) {
        .question {
            min-height: 2.25rem;
            font-size: 1rem;
        }

        .quick {
            font-size: 1rem;
        }
    }

    /* 44px hit area for a fingertip. */
    @media (pointer: coarse) {
        .question,
        .think,
        .status,
        .more-episodes {
            min-height: 2.75rem;
            display: inline-flex;
            align-items: center;
        }
    }

    .filters {
        min-width: 0;
    }

    /* One row that scrolls sideways (SearchFilterBar wraps by itself). */
    .filters.compact {
        overflow-x: auto;
        scrollbar-width: none;
    }

    .filters.compact::-webkit-scrollbar {
        display: none;
    }

    .filters.compact :global(nav) {
        flex-wrap: nowrap;
        width: max-content;
    }

    .filters.compact :global(nav button) {
        flex: none;
        white-space: nowrap;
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

    .result-groups,
    .result-groups > div {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
    }

    .results {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
    }

    .footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        font-size: 0.75rem;
        color: var(--color-surface-300);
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

<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  One library result in the homepage box, as rich as a row of the search
  overlay: poster, type icon, year, "S2 E8 · Series title", availability and a
  Play button that starts playback without opening the details. The row itself
  opens the details. Used by the results list and the strip above the input
  during a conversation. Keyboard users pick rows from the input
  (aria-activedescendant), so the Play button is a pointer target only; the
  keyboard plays the picked row with Ctrl/⌘+Enter (aria-keyshortcuts on the option).
-->
<script lang="ts">
    import { Icon, ChevronRight, Play } from 'svelte-hero-icons';
    import { getCategoryIcon, getSearchCategory } from '$lib/constants/search-categories';
    import * as m from '$lib/paraglide/messages.js';
    import type { SearchResultItem } from '$lib/api/content';
    import { descriptionExcerpt, highlightSearchTerms } from '$lib/utils/search/transformers';
    import ResultPoster from './ResultPoster.svelte';
    import { resultPoster } from './box-result-poster';
    import {
        canPlayResult,
        categoryKeyOf,
        episodeLabel,
        rowMatchedTitle,
        rowSubtitle,
        rowTypeLabel,
    } from './box-search';

    interface Props {
        item: SearchResultItem;
        query: string;
        id: string;
        active?: boolean;
        onopen: (item: SearchResultItem) => void;
        onplay: (item: SearchResultItem) => void;
        /** A series row: the chevron becomes a button that browses its seasons. */
        ondrill?: (item: SearchResultItem) => void;
    }
    let { item, query, id, active = false, onopen, onplay, ondrill }: Props = $props();

    /**
     * Why a row is here when its title does not match (the descriptions toggle):
     * a description match shows the matching stretch of the description with the
     * matched words marked, like the search overlay's card; a keyword, actor or
     * director match says so. `highlightSearchTerms` escapes the text, so the
     * only markup is its own <mark>.
     */
    const matchSnippet = $derived(
        item.reason?.kind === 'overview' && item.overview
            ? highlightSearchTerms(descriptionExcerpt(item.overview, query), query)
            : '',
    );
    const matchLabel = $derived.by(() => {
        switch (item.reason?.kind) {
            case 'keyword':
                return m.card_match_keyword();
            case 'actor':
                return m.card_match_actor();
            case 'director':
                return m.card_match_director();
            default:
                return '';
        }
    });

    const poster = $derived(resultPoster(item));
    const subtitle = $derived(rowSubtitle(item));
    const matchedTitle = $derived(rowMatchedTitle(item));
    const categoryKey = $derived(categoryKeyOf(item));
    const category = $derived(getSearchCategory(categoryKey));
    const typeLabel = $derived(rowTypeLabel(categoryKey) ?? category?.label);
    const episodeCode = $derived(episodeLabel(item));
    const typeIcon = $derived(getCategoryIcon(categoryKey));
    const playable = $derived(canPlayResult(item));
    // A series the library lacks has no seasons to browse.
    const drillable = $derived(
        ondrill !== undefined && item.type === 'series' && item.availability?.isAvailable !== false,
    );
    // Video the library has says "Available"; a title it lacks says so, and the
    // details offer the request. Music and guide-less kinds carry no signal.
    const availability = $derived(
        item.availability?.isAvailable === true
            ? 'available'
            : item.availability?.isAvailable === false
              ? 'missing'
              : null,
    );
</script>

<!-- Keyboard users pick options from the input (combobox, aria-activedescendant). -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<li
    {id}
    role="option"
    aria-selected={active}
    aria-keyshortcuts={playable ? 'Control+Enter Meta+Enter' : undefined}
    class="result"
    class:active
    data-testid="home-assistant-result"
    onclick={() => onopen(item)}>
    {#key poster.src}
        <ResultPoster
            class="thumb"
            src={poster.src}
            color={poster.color}
            tint={category?.iconColor ?? 'text-surface-400'}
            icon={typeIcon} />
    {/key}
    <span class="min-w-0 flex-1">
        <span class="row-title block truncate font-medium">
            {item.title}{#if matchedTitle}<span class="matched-title">({matchedTitle})</span>{/if}
        </span>
        <span class="meta" data-testid="home-assistant-result-meta">
            <Icon src={typeIcon} class="h-3.5 w-3.5 shrink-0 {category?.iconColor ?? ''}" />
            {#if typeLabel}<span>{typeLabel}</span>{/if}
            {#if episodeCode}<span aria-hidden="true">·</span><span class="tabular-nums">
                    {episodeCode}
                </span>{/if}
            {#if item.year}<span class="tabular-nums">{item.year}</span>{/if}
            {#if availability === 'available'}
                <span class="badge badge-available">{m.card_available()}</span>
            {:else if availability === 'missing'}
                <span class="badge">{m.modal_not_available()}</span>
            {/if}
        </span>
        {#if subtitle}
            <span class="row-subtitle block truncate text-xs text-surface-300">{subtitle}</span>
        {/if}
        {#if matchSnippet}
            <span class="match-snippet" data-testid="home-assistant-result-snippet">
                <span class="match-label">{m.card_match_description()}</span>
                <!-- Escaped by highlightSearchTerms; its <mark> is the only markup. -->
                <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                <span class="match-text">{@html matchSnippet}</span>
            </span>
        {:else if matchLabel}
            <span class="match-label block" data-testid="home-assistant-result-match">
                {matchLabel}
            </span>
        {/if}
    </span>
    {#if playable}
        <button
            type="button"
            class="play"
            tabindex="-1"
            data-testid="home-assistant-result-play"
            aria-label={m.home_search_play({ title: item.title })}
            title={m.home_search_play({ title: item.title })}
            onclick={(event) => {
                event.stopPropagation();
                onplay(item);
            }}>
            <Icon src={Play} class="h-4 w-4" aria-hidden="true" />
        </button>
    {/if}
    {#if drillable}
        <button
            type="button"
            class="drill"
            tabindex="-1"
            data-testid="home-assistant-result-drill"
            aria-label={m.home_drill_browse()}
            title={m.home_drill_browse()}
            onclick={(event) => {
                event.stopPropagation();
                ondrill?.(item);
            }}>
            <Icon src={ChevronRight} class="h-4 w-4" aria-hidden="true" />
        </button>
    {:else}
        <Icon src={ChevronRight} class="chevron h-4 w-4" aria-hidden="true" />
    {/if}
</li>

<style>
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

    /* A real button: 44 x 44 px for a fingertip, the only way in on a phone. */
    .drill {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 2.75rem;
        height: 2.75rem;
        margin: -0.5rem -0.375rem -0.5rem 0;
        border-radius: 0.75rem;
        color: var(--color-surface-300);
    }

    .drill:hover {
        background: rgb(255 255 255 / 0.08);
        color: white;
    }

    .result :global(.thumb) {
        width: 2.5rem;
        height: 3.75rem;
    }

    .meta {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.25rem 0.5rem;
        font-size: 0.75rem;
        color: var(--color-surface-300);
    }

    .badge {
        padding: 0 0.375rem;
        border-radius: 9999px;
        background: rgb(255 255 255 / 0.06);
        font-size: 0.6875rem;
    }

    .badge-available {
        background: rgb(34 197 94 / 0.15);
        color: rgb(134 239 172);
    }

    .play {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 2.25rem;
        height: 2.25rem;
        border-radius: 9999px;
        background: rgb(99 102 241 / 0.9);
        color: white;
    }

    .play:hover {
        background: rgb(129 140 248);
    }

    /* Large screens only (phones and laptops up to 1280px keep the sizes above):
       the poster grows in 2:3 steps from the same 250px "thumb" variant, which
       is still sharp at 64px even on a 2x display; text and padding follow. */
    @media (min-width: 1440px) {
        .result {
            gap: 0.875rem;
            padding: 0.625rem 0.75rem;
        }

        .result :global(.thumb) {
            width: 3rem;
            height: 4.5rem;
        }

        .row-title {
            font-size: 1.0625rem;
        }

        .meta {
            font-size: 0.8125rem;
        }

        .row-subtitle {
            font-size: 0.8125rem;
        }

        .play {
            width: 2.5rem;
            height: 2.5rem;
        }
    }

    @media (min-width: 1920px) {
        .result {
            gap: 1rem;
            padding: 0.75rem 0.875rem;
        }

        .result :global(.thumb) {
            width: 4rem;
            height: 6rem;
        }

        .row-title {
            font-size: 1.1875rem;
        }

        .meta {
            font-size: 0.875rem;
        }

        .row-subtitle {
            font-size: 0.875rem;
        }

        .badge {
            font-size: 0.75rem;
        }

        .play {
            width: 2.75rem;
            height: 2.75rem;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .result {
            transition: none;
        }
    }

    .match-snippet {
        display: block;
        margin-top: 0.25rem;
        font-size: 0.75rem;
        color: var(--color-surface-300);
        font-style: italic;
    }

    .match-snippet .match-text {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }

    .match-label {
        font-size: 0.6875rem;
        font-style: normal;
        color: var(--color-primary-400);
    }

    .matched-title {
        /* Svelte drops a leading space inside the span: keep the gap in CSS. */
        margin-left: 0.3em;
        font-weight: 400;
        color: var(--color-surface-300);
    }
</style>

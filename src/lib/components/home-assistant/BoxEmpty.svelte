<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The panel before anything is typed or asked: "Continue earlier conversation"
  (the last conversation, set aside when the modal opened), the hint, one row of
  poster tiles (continue, new episodes, picks; only with two or more), the slot's
  chips again (they sit under the panel; with the row, only the few a poster cannot
  say), the search tips and the five latest of the recent searches the ⌘F overlay keeps too. It renders into the
  panel's scroll column without a wrapper of its own.
-->
<script lang="ts">
    import { Icon, MagnifyingGlass, ArrowUturnLeft } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages.js';
    import type { HomeChip, HomeListRow, HomeTile } from '$lib/schemas/assistant-ui.js';
    import { chipLabel } from '$lib/components/ai-assistant/assistant-ui-text.js';
    import BoxSearchHints from './BoxSearchHints.svelte';
    import BoxTiles from './BoxTiles.svelte';
    import BoxListTabs from './BoxListTabs.svelte';
    import { MIN_TILES, chipsUnderTiles } from './box-tiles';

    /** Chips that stagger in; later ones share the last delay. */
    const MAX_STAGGERED_CHIPS = 6;
    /** The list is a shortcut, not a history. */
    const MAX_RECENT = 5;
    /** Posters in the list row. */
    const LIST_MAX = 10;
    /** The blend's id (the server's `MIXED_ID`). */
    const MIXED_ID = 'mixed';
    const TABS_ID = 'home-assistant-list';

    interface Props {
        chips: readonly HomeChip[];
        /** False: library search only; the hint does not mention asking. */
        aiEnabled?: boolean;
        /** Poster tiles; fewer than two: no row, and the chips stay whole. */
        tiles?: readonly HomeTile[];
        /** A time-aware greeting above the hint; empty: just the hint. */
        greeting?: string;
        /** The conversation set aside when the modal opened can be brought back. */
        canContinue: boolean;
        recentSearches: readonly string[];
        oncontinue: () => void;
        onchip: (chip: HomeChip) => void;
        ontile?: (tile: HomeTile) => void;
        /**
         * The curated list row, a second row under the first; fewer than three tiles:
         * none. Its `id` is the selected pill, `tiles` the posters shown now.
         */
        listRow?: HomeListRow | null;
        /** A pill's posters are on their way: the old ones stay, dimmed. */
        listLoading?: boolean;
        /** A pill was chosen; `byKeyboard`: focus stays on the pills. */
        onselectlist?: (id: string, byKeyboard: boolean) => void;
        onrecent: (query: string) => void;
        onclearrecent: () => void;
        /** Show the search tips (nothing typed yet) and put a picked one into the input. */
        ontip?: (tip: string) => void;
    }
    let {
        chips,
        aiEnabled = true,
        tiles = [],
        greeting = '',
        canContinue,
        recentSearches,
        oncontinue,
        onchip,
        ontile,
        listRow = null,
        listLoading = false,
        onselectlist,
        onrecent,
        onclearrecent,
        ontip,
    }: Props = $props();

    const showTiles = $derived(tiles.length >= MIN_TILES && !!ontile);
    // A phone scrolls sideways like the rest, so it gets every poster too.
    const listTiles = $derived(listRow ? listRow.tiles.slice(0, LIST_MAX) : []);
    const showList = $derived(listTiles.length >= MIN_TILES && !!ontile);
    // A row that is loading keeps its place even if the old posters are all there is.
    const listChoices = $derived(
        (listRow?.choices ?? []).map((choice) => ({
            id: choice.id,
            label: choice.id === MIXED_ID ? m.home_assistant_list_mixed() : choice.name,
        })),
    );
    const switcher = $derived(listChoices.length >= 2 && !!onselectlist);
    const listName = $derived(
        listRow?.id === MIXED_ID ? m.home_assistant_list_mixed() : (listRow?.name ?? ''),
    );
    const shownChips = $derived(showTiles ? chipsUnderTiles(chips, tiles) : chips);
    const recent = $derived(recentSearches.slice(0, MAX_RECENT));
</script>

{#if canContinue}
    <button
        type="button"
        class="continue-earlier"
        data-testid="home-assistant-continue-earlier"
        onclick={oncontinue}>
        <Icon src={ArrowUturnLeft} class="h-3.5 w-3.5" aria-hidden="true" />
        {m.home_assistant_continue_earlier()}
    </button>
{/if}
{#if greeting}
    <p class="text-surface-100 text-base" data-testid="home-assistant-greeting">{greeting}</p>
{/if}
<p class="text-surface-400 text-sm">
    {aiEnabled ? m.home_assistant_empty() : m.home_searchonly_empty()}
</p>
{#if ontip}
    <BoxSearchHints onpick={ontip} />
{/if}
{#if showTiles && ontile}
    <BoxTiles {tiles} {ontile} />
{/if}
{#if showList && ontile && listRow}
    {#if switcher && onselectlist}
        <BoxListTabs
            choices={listChoices}
            selectedId={listRow.id}
            idBase={TABS_ID}
            onselect={onselectlist} />
        <BoxTiles
            tiles={listTiles}
            {ontile}
            panel={{
                id: `${TABS_ID}-panel`,
                labelledby: `${TABS_ID}-tab-${Math.max(
                    0,
                    listChoices.findIndex((choice) => choice.id === listRow.id),
                )}`,
            }}
            loading={listLoading}
            stableHeight
            testid="home-assistant-list-row" />
    {:else}
        <BoxTiles
            tiles={listTiles}
            {ontile}
            heading={listName}
            label={m.home_assistant_list_row({ list: listName })}
            testid="home-assistant-list-row" />
    {/if}
{/if}
<!-- The slot's chips sit under the panel, so the empty panel repeats them. -->
{#if shownChips.length > 0}
    <div
        class="panel-chips"
        role="group"
        aria-label={m.home_assistant_suggestions()}
        data-testid="home-assistant-panel-chips">
        {#each shownChips as chip, chipIndex (chipIndex)}
            <button
                type="button"
                class="slot-chip"
                style="--stagger: {Math.min(chipIndex, MAX_STAGGERED_CHIPS - 1)}"
                onclick={() => onchip(chip)}>
                {chipLabel(chip)}
            </button>
        {/each}
    </div>
{/if}
<!-- Shared with the search overlay: the same list in both places. -->
{#if recent.length > 0}
    <section class="recent" data-testid="home-assistant-recent">
        <div class="recent-head">
            <h3 class="recent-title">{m.search_recent_searches()}</h3>
            <button type="button" class="recent-clear" onclick={onclearrecent}>
                {m.search_clear_recent()}
            </button>
        </div>
        {#each recent as entry (entry)}
            <button type="button" class="recent-item" onclick={() => onrecent(entry)}>
                <Icon
                    src={MagnifyingGlass}
                    class="w-4 h-4 shrink-0 text-surface-400"
                    aria-hidden="true" />
                <span class="truncate">{entry}</span>
            </button>
        {/each}
    </section>
{/if}

<style>
    /* Repeated from BoxSlot, which shows the same chips. */
    .slot-chip {
        flex: none;
        height: 2rem;
        padding: 0 0.75rem;
        border-radius: 9999px;
        border: 1px solid var(--color-surface-600);
        background: rgb(var(--color-surface-800-rgb) / 0.6);
        font-size: 0.875rem;
        white-space: nowrap;
    }

    .slot-chip:hover {
        border-color: var(--color-primary-500);
    }

    /* One step larger on the largest screens. */
    @media (min-width: 1920px) {
        .slot-chip {
            height: 2.25rem;
            padding: 0 0.875rem;
            font-size: 1rem;
        }
    }

    /* Fingertips: 44px targets. */
    @media (pointer: coarse) {
        .slot-chip {
            height: 2.75rem;
        }

        .recent-clear,
        .recent-item,
        .continue-earlier {
            min-height: 2.75rem;
        }
    }

    /* Recent searches: the search overlay's empty-state list, compact. */
    .recent {
        display: flex;
        flex-direction: column;
        gap: 0.125rem;
    }

    .recent-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 0.125rem;
    }

    .continue-earlier {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        margin-bottom: 0.75rem;
        padding: 0.25rem 0.625rem;
        border-radius: 9999px;
        border: 1px solid rgb(255 255 255 / 0.08);
        background: rgb(255 255 255 / 0.03);
        color: var(--color-primary-200);
        font-size: 0.8125rem;
        transition:
            background-color 0.15s ease,
            border-color 0.15s ease;
    }
    .continue-earlier:hover {
        background: rgb(99 102 241 / 0.12);
        border-color: rgb(99 102 241 / 0.35);
    }
    .continue-earlier:focus-visible {
        outline: 2px solid rgb(129 140 248);
        outline-offset: 2px;
    }

    .recent-title {
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--color-surface-300);
    }

    .recent-clear {
        padding: 0.25rem 0.5rem;
        font-size: 0.75rem;
        color: var(--color-surface-300);
    }

    .recent-clear:hover {
        color: var(--color-surface-50);
    }

    .recent-item {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        min-width: 0;
        padding: 0.25rem 0.75rem;
        border-radius: 0.5rem;
        text-align: left;
        font-size: 0.8125rem;
        color: var(--color-surface-200);
    }

    .recent-item:hover {
        background: rgb(255 255 255 / 0.05);
    }

    .recent-item:focus-visible,
    .recent-clear:focus-visible {
        outline: 2px solid var(--color-primary-400);
        outline-offset: -2px;
    }

    .panel-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
    }

    /* Chips fade up. */
    .panel-chips .slot-chip {
        animation: home-assistant-rise 200ms cubic-bezier(0.2, 0, 0, 1) both;
        animation-delay: calc(120ms + var(--stagger, 0) * 30ms);
    }

    @keyframes home-assistant-rise {
        from {
            opacity: 0;
            transform: translateY(4px);
        }
    }

    @keyframes home-assistant-fade {
        from {
            opacity: 0;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .panel-chips .slot-chip {
            animation: home-assistant-fade 120ms linear both;
        }
    }
</style>

<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  One horizontal row of poster tiles on the empty modal: where the user left
  off, new episodes, a pick or two. Scrolls sideways like the chips row (touch,
  trackpad, and a mouse drag or wheel through dragScroll). Clicking a tile is
  the owner's business (the same handlers as a card in an answer).
-->
<script lang="ts">
    import { isSeries } from '$lib/shared/media-types';
    import { dragScroll } from '$lib/actions/drag-scroll';
    import * as m from '$lib/paraglide/messages.js';
    import { getExternalIdFor } from '$lib/utils/external-ids.js';
    import type { HomeTile } from '$lib/schemas/assistant-ui.js';
    import BoxTile from './BoxTile.svelte';
    import { tileEpisodeCode } from './box-tiles';

    interface Props {
        tiles: readonly HomeTile[];
        ontile: (tile: HomeTile) => void;
        /** A heading over the row (the curated list's name); the first row has none. */
        heading?: string;
        /** Accessible name of the row; default "Watch next". */
        label?: string;
        /** Tiles shown at most (a phone shows fewer); default all. */
        max?: number;
        testid?: string;
        /** The row is a tab panel (see BoxListTabs): its role, id and the tab that names it. */
        panel?: { id: string; labelledby: string };
        /** A new set is on its way: the posters stay, dimmed; the row keeps its height. */
        loading?: boolean;
        /** Reserve the height of a row with a title line, so a swap does not move the page. */
        stableHeight?: boolean;
    }
    let {
        tiles,
        ontile,
        heading = '',
        label = m.home_assistant_tiles(),
        max = Number.POSITIVE_INFINITY,
        testid = 'home-assistant-tiles',
        panel,
        loading = false,
        stableHeight = false,
    }: Props = $props();
    const shown = $derived(tiles.slice(0, max));
    /** Poster 9rem + title and line under it (a request badge is the tallest line). */
    const ROW_MIN_HEIGHT = '12rem';

    function line(tile: HomeTile): string {
        // A list mixes movies and series, so each says which it is; a
        // requestable one says that too.
        if (tile.kind === 'list') {
            const type = isSeries(tile.movie.mediaType) ? m.media_series() : m.media_movie();
            // The mixed row names the service each title comes from.
            return [
                type,
                ...(tile.source ? [tile.source] : []),
                ...(tile.movie.actionType === 'request' ? [m.request()] : []),
            ].join(' · ');
        }
        if (tile.kind === 'pick') return m.home_assistant_tile_pick();
        if (tile.kind === 'new') return m.home_assistant_tile_new();
        return tileEpisodeCode(tile) ?? m.home_assistant_tile_new();
    }
</script>

{#if heading}
    <h3 class="heading" data-testid="{testid}-heading">{heading}</h3>
{/if}
<div
    class="tiles"
    class:loading
    role={panel ? 'tabpanel' : 'group'}
    id={panel?.id}
    aria-labelledby={panel?.labelledby}
    aria-label={panel ? undefined : label}
    aria-busy={loading || undefined}
    data-loading={loading || undefined}
    style:min-height={stableHeight ? ROW_MIN_HEIGHT : undefined}
    data-testid={testid}
    use:dragScroll>
    {#each shown as tile (tile.kind + (getExternalIdFor(tile.movie.externalIds, 'internal') ?? tile.movie.title))}
        <BoxTile {tile} line={line(tile)} onclick={() => ontile(tile)} />
    {/each}
</div>

<style>
    .heading {
        margin: 0.25rem 0 -0.25rem;
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--color-surface-300);
    }

    .tiles {
        display: flex;
        gap: 0.625rem;
        flex: none;
        overflow-x: auto;
        overflow-y: hidden;
        padding-bottom: 0.25rem;
        scroll-snap-type: x proximity;
        scrollbar-width: none;
    }

    .tiles.loading {
        opacity: 0.55;
        transition: opacity 0.15s ease;
    }

    .tiles::-webkit-scrollbar {
        display: none;
    }

    .tiles:global([data-overflow-end]) {
        mask-image: linear-gradient(to right, #000 calc(100% - 3rem), transparent);
    }

    .tiles:global([data-overflow-start]) {
        mask-image: linear-gradient(to right, transparent, #000 3rem);
    }

    .tiles:global([data-overflow-start][data-overflow-end]) {
        mask-image: linear-gradient(
            to right,
            transparent,
            #000 3rem,
            #000 calc(100% - 3rem),
            transparent
        );
    }

    .tiles:global([data-dragging]) {
        cursor: grabbing;
        user-select: none;
    }
</style>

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
    import { dragScroll } from '$lib/actions/drag-scroll';
    import * as m from '$lib/paraglide/messages.js';
    import { getExternalIdFor } from '$lib/utils/external-ids.js';
    import type { HomeTile } from '$lib/schemas/assistant-ui.js';
    import BoxTile from './BoxTile.svelte';
    import { tileEpisodeCode } from './box-tiles';

    interface Props {
        tiles: readonly HomeTile[];
        ontile: (tile: HomeTile) => void;
    }
    let { tiles, ontile }: Props = $props();

    function line(tile: HomeTile): string {
        if (tile.kind === 'pick') return m.home_assistant_tile_pick();
        if (tile.kind === 'new') return m.home_assistant_tile_new();
        return tileEpisodeCode(tile) ?? m.home_assistant_tile_new();
    }
</script>

<div
    class="tiles"
    role="group"
    aria-label={m.home_assistant_tiles()}
    data-testid="home-assistant-tiles"
    use:dragScroll>
    {#each tiles as tile (tile.kind + (getExternalIdFor(tile.movie.externalIds, 'internal') ?? tile.movie.title))}
        <BoxTile {tile} line={line(tile)} onclick={() => ontile(tile)} />
    {/each}
</div>

<style>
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

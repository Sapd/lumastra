<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  One poster tile: a 96×144 frame that is reserved (tinted) before the image
  loads, so nothing moves when it arrives, the title and a short line. A
  failed image keeps the tint and shows the title's first letter.
-->
<script lang="ts">
    import { imageFromIds } from '$lib/utils/image-utils';
    import { isSeries } from '$lib/shared/media-types';
    import type { HomeTile } from '$lib/schemas/assistant-ui.js';
    import { tileTitle } from './box-tiles';

    interface Props {
        tile: HomeTile;
        line: string;
        onclick: () => void;
    }
    let { tile, line, onclick }: Props = $props();

    const title = $derived(tileTitle(tile));
    const src = $derived(
        imageFromIds(
            tile.movie.externalIds,
            'poster',
            isSeries(tile.movie.mediaType) ? 'tv' : 'movie',
            {
                size: 'card',
            },
        ),
    );
    let loaded = $state(false);
    let failed = $state(false);
</script>

<button
    type="button"
    class="tile"
    data-kind={tile.kind}
    aria-label={line ? `${title}, ${line}` : title}
    {onclick}>
    <span class="poster" class:loaded>
        {#if src && !failed}
            <img
                {src}
                alt=""
                width="96"
                height="144"
                loading="eager"
                decoding="async"
                onload={() => (loaded = true)}
                onerror={() => (failed = true)} />
        {:else}
            <span class="initial" aria-hidden="true">{title.charAt(0).toUpperCase()}</span>
        {/if}
    </span>
    <span class="title">{title}</span>
    {#if line}
        <span
            class="line"
            class:badge={tile.kind === 'list' && tile.movie.actionType === 'request'}>
            {line}
        </span>
    {/if}
</button>

<style>
    .tile {
        flex: none;
        width: 6rem;
        display: flex;
        flex-direction: column;
        gap: 0.125rem;
        text-align: left;
        scroll-snap-align: start;
    }

    /* The frame has its size and tint from the first paint. */
    .poster {
        position: relative;
        display: block;
        width: 6rem;
        height: 9rem;
        overflow: hidden;
        border-radius: 0.5rem;
        background: linear-gradient(
            160deg,
            var(--color-surface-700),
            rgb(var(--color-surface-800-rgb) / 0.9)
        );
        box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.06);
        transition: box-shadow 0.15s ease;
    }

    .poster img {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        opacity: 0;
        transition: opacity 0.2s ease;
    }

    .poster.loaded img {
        opacity: 1;
    }

    .initial {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        font-size: 1.75rem;
        font-weight: 600;
        color: var(--color-surface-300);
    }

    .tile:hover .poster {
        box-shadow: inset 0 0 0 2px var(--color-primary-500);
    }

    .tile:focus-visible {
        outline: 2px solid var(--color-primary-400);
        outline-offset: 2px;
        border-radius: 0.5rem;
    }

    .title {
        margin-top: 0.25rem;
        font-size: 0.8125rem;
        line-height: 1.2;
        color: var(--color-surface-100);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .line {
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 0.75rem;
        color: var(--color-surface-300);
    }

    /* "Request": the title is not in the library yet. */
    .line.badge {
        align-self: flex-start;
        padding: 0 0.375rem;
        border-radius: 9999px;
        border: 1px solid var(--color-primary-500);
        color: var(--color-primary-200);
        font-size: 0.6875rem;
        line-height: 1.25rem;
    }

    @media (prefers-reduced-motion: reduce) {
        .poster img,
        .poster {
            transition: none;
        }
    }
</style>

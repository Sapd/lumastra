<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  A fixed-size picture slot for a row. The slot is there from the first paint:
  a tint of the row's type colour (or the picture's own dominant colour when the
  API gave one) with the type icon. The picture sits on top and fades in when it
  has loaded, so nothing shifts and nothing pops. A picture that fails to load
  leaves the placeholder. Size and shape come from the parent via `class`.
-->
<script lang="ts">
    import { Icon, type IconSource } from 'svelte-hero-icons';

    interface Props {
        src: string;
        /** Dominant colour of the picture (`#rrggbb`), used instead of the type tint. */
        color?: string;
        /** Tailwind text colour of the row's type: the placeholder tint comes from it. */
        tint?: string;
        icon: IconSource;
        class?: string;
    }
    let { src, color, tint = '', icon, class: className = '' }: Props = $props();

    let loaded = $state(false);
    let failed = $state(false);

    // A picture that was cached before this component came alive never fires `load`.
    function showIfCached(node: HTMLImageElement): void {
        if (node.complete && node.naturalWidth > 0) loaded = true;
    }
</script>

<span
    class="slot {tint} {className}"
    style:background-color={color}
    data-testid="home-assistant-poster"
    data-loaded={loaded}>
    <Icon src={icon} class="slot-icon" aria-hidden="true" />
    {#if src && !failed}
        <img
            {@attach showIfCached}
            class="pic"
            class:shown={loaded}
            {src}
            alt=""
            loading="lazy"
            decoding="async"
            onload={() => (loaded = true)}
            onerror={() => (failed = true)} />
    {/if}
</span>

<style>
    .slot {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        flex: none;
        overflow: hidden;
        border-radius: 0.375rem;
        background-color: color-mix(in srgb, currentColor 14%, rgb(255 255 255 / 0.04));
    }

    .slot :global(.slot-icon) {
        width: 40%;
        max-width: 1.5rem;
        opacity: 0.55;
    }

    .pic {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        opacity: 0;
    }

    .pic.shown {
        opacity: 1;
        transition: opacity 220ms ease-out;
    }

    @media (prefers-reduced-motion: reduce) {
        .pic.shown {
            transition: none;
        }
    }
</style>

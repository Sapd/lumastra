<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The search tips (episode numbers, year range, minimum rating, genre,
  exclusion), always in view while nothing is typed yet: the ⌘F overlay kept
  them behind a "Search tips" fold. A tip is a button that puts its text into
  the input; the owner hides the row as soon as typing starts.
-->
<script lang="ts">
    import * as m from '$lib/paraglide/messages.js';
    import { SEARCH_TIPS } from './box-search';

    interface Props {
        onpick: (tip: string) => void;
    }
    let { onpick }: Props = $props();
</script>

<div class="hints" role="group" aria-label={m.search_tips()} data-testid="home-assistant-hints">
    <span class="label">{m.search_tips_try()}:</span>
    {#each SEARCH_TIPS as tip (tip)}
        <button type="button" class="tip" onclick={() => onpick(tip)}>{tip}</button>
    {/each}
</div>

<style>
    .hints {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.75rem;
        color: var(--color-surface-300);
    }

    .tip {
        padding: 0.25rem 0.5rem;
        border-radius: 0.25rem;
        background: rgb(255 255 255 / 0.05);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        color: var(--color-surface-100);
        transition: background-color 150ms ease;
    }

    .tip:hover {
        background: rgb(255 255 255 / 0.1);
    }

    .tip:focus-visible {
        outline: 2px solid var(--color-primary-400, #a5b4fc);
        outline-offset: 1px;
    }

    /* 44px hit area for a fingertip. */
    @media (pointer: coarse) {
        .tip {
            min-height: 2.75rem;
            display: inline-flex;
            align-items: center;
            padding: 0 0.75rem;
        }
    }
</style>

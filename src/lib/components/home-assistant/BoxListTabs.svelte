<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The pills over the curated list row: one per service (and the blend). A
  tablist: the selected pill is the one tab stop, Left/Right/Home/End move the
  selection (and focus) and the row below is its tabpanel. The pills scroll
  sideways on narrow screens; they never wrap.
-->
<script lang="ts">
    import { dragScroll } from '$lib/actions/drag-scroll';
    import * as m from '$lib/paraglide/messages.js';

    interface Choice {
        id: string;
        label: string;
    }
    interface Props {
        choices: readonly Choice[];
        selectedId: string;
        /** Id prefix: pills are `<idBase>-tab-<n>`; the panel is `<idBase>-panel`. */
        idBase: string;
        /** `byKeyboard`: Enter, Space or an arrow, so focus stays on the pills. */
        onselect: (id: string, byKeyboard: boolean) => void;
    }
    let { choices, selectedId, idBase, onselect }: Props = $props();

    let listEl = $state<HTMLElement | null>(null);

    function onkeydown(event: KeyboardEvent, index: number): void {
        let next: number;
        if (event.key === 'ArrowRight') next = (index + 1) % choices.length;
        else if (event.key === 'ArrowLeft') next = (index - 1 + choices.length) % choices.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = choices.length - 1;
        else return;
        event.preventDefault();
        onselect(choices[next].id, true);
        const buttons = listEl?.querySelectorAll<HTMLElement>('[role="tab"]');
        const target = buttons?.[next];
        target?.focus();
        target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
</script>

<div
    class="tabs"
    role="tablist"
    aria-label={m.home_assistant_list_switcher()}
    data-testid="home-assistant-list-tabs"
    bind:this={listEl}
    use:dragScroll>
    {#each choices as choice, index (choice.id)}
        {@const selected = choice.id === selectedId}
        <button
            type="button"
            role="tab"
            class="tab"
            id="{idBase}-tab-{index}"
            aria-selected={selected}
            aria-controls="{idBase}-panel"
            tabindex={selected ? 0 : -1}
            data-choice={choice.id}
            onkeydown={(event) => onkeydown(event, index)}
            onclick={(event) => onselect(choice.id, event.detail === 0)}>
            {choice.label}
        </button>
    {/each}
</div>

<style>
    .tabs {
        display: flex;
        gap: 0.5rem;
        flex: none;
        overflow-x: auto;
        overflow-y: hidden;
        scrollbar-width: none;
        padding: 0.125rem 0;
    }

    .tabs::-webkit-scrollbar {
        display: none;
    }

    /* The look of the box's chips, with a filled state for the selected pill. */
    .tab {
        flex: none;
        height: 2rem;
        padding: 0 0.75rem;
        border-radius: 9999px;
        border: 1px solid var(--color-surface-600);
        background: rgb(var(--color-surface-800-rgb) / 0.6);
        font-size: 0.875rem;
        white-space: nowrap;
        transition:
            border-color 0.15s ease,
            background-color 0.15s ease;
    }

    .tab:hover {
        border-color: var(--color-primary-500);
    }

    .tab[aria-selected='true'] {
        border-color: var(--color-primary-500);
        background: rgb(99 102 241 / 0.2);
        color: var(--color-primary-100);
    }

    .tab:focus-visible {
        outline: 2px solid var(--color-primary-400);
        outline-offset: 2px;
    }

    @media (min-width: 1920px) {
        .tab {
            height: 2.25rem;
            padding: 0 0.875rem;
            font-size: 1rem;
        }
    }

    /* Fingertips: 44px targets. */
    @media (pointer: coarse) {
        .tab {
            height: 2.75rem;
        }
    }

    .tabs:global([data-dragging]) {
        cursor: grabbing;
        user-select: none;
    }
</style>

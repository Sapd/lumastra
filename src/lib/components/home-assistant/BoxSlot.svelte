<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The assistant's slot: in the page flow, fixed height, identical whether the
  modal is open or not. One input row and one chip row that scrolls sideways.
  HomeAssistantBox owns the draft, the modal and what a click does.
-->
<script lang="ts">
    import { dragScroll } from '$lib/actions/drag-scroll';
    import { fade } from 'svelte/transition';
    import { Icon, Sparkles, PaperAirplane, MagnifyingGlass } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages.js';
    import type { HomeChip } from '$lib/schemas/assistant-ui.js';
    import { chipLabel } from '$lib/components/ai-assistant/assistant-ui-text.js';

    /** How often the closed slot's placeholder moves on to the next chip. */
    const PLACEHOLDER_ROTATE_MS = 4000;
    const PLACEHOLDER_FADE_MS = 300;

    interface Props {
        chips: readonly HomeChip[];
        chatbotName: string;
        /** False: the box is the library search only (no assistant wording, no chips). */
        aiEnabled?: boolean;
        /** A time-aware line that comes first in the closed slot's rotation ("Good evening. What shall it be?"). */
        placeholderLine?: string;
        draft: string;
        open: boolean;
        reducedMotion: boolean;
        maxLength: number;
        inputId: string;
        panelId: string;
        slotEl?: HTMLElement | null;
        inputEl?: HTMLTextAreaElement | null;
        onopen: () => void;
        onsend: () => void;
        onkeydown: (event: KeyboardEvent) => void;
        onchip: (chip: HomeChip) => void;
    }
    let {
        chips,
        chatbotName,
        aiEnabled = true,
        placeholderLine = '',
        draft = $bindable(),
        open,
        reducedMotion,
        maxLength,
        inputId,
        panelId,
        slotEl = $bindable(null),
        inputEl = $bindable(null),
        onopen,
        onsend,
        onkeydown,
        onchip,
    }: Props = $props();

    let placeholderIndex = $state(0);
    let slotHovered = $state(false);
    let slotFocused = $state(false);
    let documentHidden = $state(false);

    const rotationTexts = $derived(
        !aiEnabled
            ? []
            : [
                  ...(placeholderLine ? [placeholderLine] : []),
                  ...chips.map((chip) =>
                      m.home_assistant_placeholder_chip({ text: chipLabel(chip) }),
                  ),
              ],
    );
    /** The overlay replaces the native placeholder only where it can rotate. */
    const overlayShown = $derived(
        rotationTexts.length >= 2 && !reducedMotion && !open && !slotFocused && draft === '',
    );
    const rotating = $derived(overlayShown && !slotHovered && !documentHidden);
    const placeholderText = $derived(
        rotationTexts.length > 0 ? rotationTexts[placeholderIndex % rotationTexts.length] : '',
    );

    $effect(() => {
        const onVisibility = (): void => {
            documentHidden = document.hidden;
        };
        onVisibility();
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    });

    // Moves on every few seconds while the field is idle, empty and in view.
    $effect(() => {
        if (!rotating) return;
        const timer = setInterval(() => {
            placeholderIndex = (placeholderIndex + 1) % rotationTexts.length;
        }, PLACEHOLDER_ROTATE_MS);
        return () => clearInterval(timer);
    });
</script>

<!-- The slot: in the page flow, fixed height, identical open or closed. -->
<div
    class="home-assistant-slot"
    class:search-only={!aiEnabled}
    bind:this={slotEl}
    data-testid="home-assistant-slot">
    <label class="sr-only" for={inputId}>
        {aiEnabled ? m.home_assistant_label({ name: chatbotName }) : m.home_searchonly_label()}
    </label>
    <div class="slot-input-row">
        <Icon
            src={aiEnabled ? Sparkles : MagnifyingGlass}
            class="w-5 h-5 text-primary-400 shrink-0"
            aria-hidden="true" />
        <div class="slot-input-wrap">
            <textarea
                id={inputId}
                bind:this={inputEl}
                bind:value={draft}
                rows="1"
                maxlength={maxLength}
                placeholder={aiEnabled
                    ? m.home_assistant_placeholder()
                    : m.home_searchonly_placeholder()}
                aria-haspopup="dialog"
                aria-controls={panelId}
                class="slot-input"
                class:placeholder-hidden={overlayShown}
                aria-keyshortcuts="/"
                onclick={onopen}
                oninput={onopen}
                {onkeydown}
                onfocus={() => (slotFocused = true)}
                onblur={() => (slotFocused = false)}
                onmouseenter={() => (slotHovered = true)}
                onmouseleave={() => (slotHovered = false)}></textarea>
            {#if overlayShown}
                <!-- A native placeholder cannot cross-fade. The real one stays for screen readers. -->
                {#key placeholderIndex}
                    <span
                        class="slot-placeholder"
                        aria-hidden="true"
                        data-testid="home-assistant-placeholder"
                        in:fade={{ duration: PLACEHOLDER_FADE_MS }}
                        out:fade={{ duration: PLACEHOLDER_FADE_MS }}>
                        {placeholderText}
                    </span>
                {/key}
            {/if}
        </div>
        {#if draft === '' && !slotFocused && !open}
            <!-- The shortcut, shown like the search button's (⌘F) hint; not on a phone. -->
            <kbd class="slot-kbd" aria-hidden="true" data-testid="home-assistant-shortcut">/</kbd>
        {/if}
        <button
            type="button"
            class="slot-send"
            aria-label={aiEnabled ? m.home_assistant_send() : m.search()}
            aria-expanded={open}
            aria-controls={panelId}
            onclick={onsend}>
            <Icon
                src={aiEnabled ? PaperAirplane : MagnifyingGlass}
                class="w-5 h-5"
                aria-hidden="true" />
        </button>
    </div>
    {#if aiEnabled}
        <div
            class="slot-chips"
            role="group"
            aria-label={m.home_assistant_suggestions()}
            use:dragScroll>
            {#each chips as chip, chipIndex (chipIndex)}
                <button
                    type="button"
                    class="slot-chip"
                    aria-haspopup="dialog"
                    onclick={() => onchip(chip)}>
                    {chipLabel(chip)}
                </button>
            {/each}
        </div>
    {/if}
</div>

<style>
    /* Fixed height: 3rem input row + 0.5rem gap + 2rem chip row + padding.
       It must not depend on its content, or the widgets below would move. */
    .home-assistant-slot {
        height: 6rem;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        overflow: hidden;
    }

    /* Search only: no chip row, so just the input row. */
    .home-assistant-slot.search-only {
        height: 3rem;
    }

    /* The input row, input and send button are repeated in BoxComposer (the
       panel's input row looks the same): keep the two in step. */
    .slot-input-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        height: 3rem;
        flex: none;
        padding: 0 0.75rem;
        border-radius: 0.75rem;
        border: 1px solid var(--color-surface-600);
        background: rgb(var(--color-surface-800-rgb) / 0.8);
    }

    .slot-input-row:focus-within {
        border-color: var(--color-primary-500);
    }

    .slot-input-wrap {
        position: relative;
        flex: 1;
        min-width: 0;
    }

    /* A textarea is inline by default: it sat on a text baseline inside the
       wrap, whose line box was taller than the 1.5rem field (room for
       descenders). The wrap centred that taller box, so the text rode high
       next to the centred icon. As a block the wrap is exactly the field. */
    .slot-input-wrap .slot-input {
        display: block;
        width: 100%;
    }

    /* The rotating hint sits over the input; clicks go through to the input. */
    .slot-placeholder {
        position: absolute;
        inset: 0;
        line-height: 1.5rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        pointer-events: none;
        color: var(--color-surface-400);
    }

    .slot-input.placeholder-hidden::placeholder {
        color: transparent;
    }

    .slot-input {
        flex: 1;
        min-width: 0;
        height: 1.5rem;
        line-height: 1.5rem;
        resize: none;
        overflow: hidden;
        background: transparent;
        border: 0;
        outline: none;
        padding: 0;
    }

    .slot-send {
        flex: none;
        display: grid;
        place-items: center;
        width: 2rem;
        height: 2rem;
        border-radius: 9999px;
        color: var(--color-primary-400);
    }

    /* One row, scrolls sideways, never wraps. */
    .slot-chips {
        display: flex;
        flex-wrap: nowrap;
        gap: 0.5rem;
        height: 2rem;
        flex: none;
        overflow-x: auto;
        overflow-y: hidden;
        scrollbar-width: none;
    }

    .slot-chips::-webkit-scrollbar {
        display: none;
    }

    /* More chips past an edge: fade that edge (set by the dragScroll action). */
    .slot-chips:global([data-overflow-end]) {
        mask-image: linear-gradient(to right, #000 calc(100% - 3rem), transparent);
    }

    .slot-chips:global([data-overflow-start]) {
        mask-image: linear-gradient(to right, transparent, #000 3rem);
    }

    .slot-chips:global([data-overflow-start][data-overflow-end]) {
        mask-image: linear-gradient(
            to right,
            transparent,
            #000 3rem,
            #000 calc(100% - 3rem),
            transparent
        );
    }

    .slot-chips:global([data-dragging]) {
        cursor: grabbing;
        user-select: none;
    }

    /* Repeated in BoxEmpty (the empty panel shows the same chips). */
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

    .slot-kbd {
        display: none;
        flex: none;
        padding: 0.0625rem 0.375rem;
        border-radius: 0.25rem;
        background: var(--color-surface-700);
        color: var(--color-surface-300);
        font-size: 0.75rem;
        line-height: 1.25rem;
    }

    @media (min-width: 640px) {
        .slot-kbd {
            display: inline-block;
        }
    }

    /* Fingertips: 44px targets. The slot stays a fixed height (per device),
       it just is taller than with a mouse. */
    @media (pointer: coarse) {
        .home-assistant-slot {
            height: 6.75rem;
        }

        .slot-chips,
        .slot-chip {
            height: 2.75rem;
        }

        .slot-send {
            width: 2.75rem;
            height: 2.75rem;
        }
    }
</style>

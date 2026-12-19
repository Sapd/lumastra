<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The panel's input row: search until a conversation starts, then the
  assistant's mark. It sits at the top of the panel (under the header) while
  the panel is empty or searching and docks to the bottom once a conversation
  exists (always at the bottom on a phone, next to the keyboard). It is the one
  node in both places: only its flex `order` changes, so focus, caret and the
  combobox wiring stay; the owner animates the move. While a results list or the strip is open the textarea is
  a combobox for it (the rows are picked with the arrow keys through
  aria-activedescendant); HomeAssistantBox owns the keys and the ids.
-->
<script lang="ts">
    import { Icon, Sparkles, PaperAirplane, MagnifyingGlass } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages.js';

    interface Props {
        chatbotName: string;
        draft: string;
        inputEl?: HTMLTextAreaElement | null;
        maxLength: number;
        /** A conversation is on screen. */
        conversing: boolean;
        /** At the bottom of the panel (a conversation, or a phone) instead of under the header. */
        docked: boolean;
        formEl?: HTMLFormElement | null;
        waiting: boolean;
        /** The answer text is streaming: the running light has done its job. */
        streaming: boolean;
        role: 'combobox' | undefined;
        expanded: boolean | undefined;
        autocomplete: 'list' | undefined;
        controls: string | undefined;
        activedescendant: string | undefined;
        onkeydown: (event: KeyboardEvent) => void;
        onsubmit: () => void;
    }
    let {
        chatbotName,
        draft = $bindable(),
        inputEl = $bindable(null),
        maxLength,
        conversing,
        docked,
        formEl = $bindable(null),
        waiting,
        streaming,
        role,
        expanded,
        autocomplete,
        controls,
        activedescendant,
        onkeydown,
        onsubmit,
    }: Props = $props();
</script>

<form
    class="panel-input-row"
    class:docked
    data-docked={docked}
    bind:this={formEl}
    onsubmit={(event) => {
        event.preventDefault();
        onsubmit();
    }}>
    <!-- Search until a conversation starts, then the assistant's mark. -->
    <Icon
        src={conversing ? Sparkles : MagnifyingGlass}
        class="panel-input-icon w-4 h-4"
        aria-hidden="true" />
    <textarea
        bind:this={inputEl}
        bind:value={draft}
        data-autofocus
        rows="1"
        maxlength={maxLength}
        placeholder={m.home_assistant_placeholder()}
        aria-label={m.home_assistant_label({ name: chatbotName })}
        {role}
        aria-expanded={expanded}
        aria-autocomplete={autocomplete}
        aria-controls={controls}
        aria-activedescendant={activedescendant}
        class="slot-input"
        {onkeydown}></textarea>
    <button
        type="submit"
        class="slot-send"
        aria-label={m.home_assistant_send()}
        disabled={waiting || !draft.trim()}>
        <Icon src={PaperAirplane} class="w-5 h-5" aria-hidden="true" />
    </button>
    {#if waiting && !streaming}
        <!-- Runs along the bottom border until the answer text arrives. -->
        <span class="running-light" aria-hidden="true" data-testid="home-assistant-running-light"
        ></span>
    {/if}
</form>

<style>
    /* The row, input and send button repeat BoxSlot's (the slot's input looks
       the same): keep the two in step. */
    .panel-input-row {
        position: relative;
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

    /* Under the header by default (after it in the DOM, so Tab goes the way the eye does);
       the bottom once docked. */
    .panel-input-row.docked {
        order: 1;
    }

    .panel-input-row:focus-within {
        border-color: var(--color-primary-500);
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

    .slot-send:disabled {
        opacity: 0.4;
        cursor: not-allowed;
    }

    @media (pointer: coarse) {
        .slot-send {
            width: 2.75rem;
            height: 2.75rem;
        }
    }

    :global(.panel-input-icon) {
        flex: none;
        color: var(--color-surface-400);
    }

    /* The thin running light under the input row while waiting. */
    .running-light {
        position: absolute;
        left: 0.75rem;
        right: 0.75rem;
        bottom: -1px;
        height: 2px;
        overflow: hidden;
        pointer-events: none;
    }

    .running-light::before {
        content: '';
        position: absolute;
        inset: 0;
        width: 30%;
        background: linear-gradient(90deg, transparent, var(--color-primary-400), transparent);
        transform: translateX(-100%);
        animation: home-assistant-run 1.4s cubic-bezier(0.4, 0, 0.6, 1) infinite;
    }

    @keyframes home-assistant-run {
        to {
            transform: translateX(334%);
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .running-light::before {
            animation: none;
            width: 100%;
            transform: none;
            opacity: 0.6;
        }
    }
</style>

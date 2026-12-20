<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The panel's input row: search until a conversation starts, then the
  assistant's mark. While the panel is empty or searching it is the panel's
  TITLE, like the search overlay's header: a search icon and large text across
  the top, with the descriptions toggle and the close button in the same row.
  Once a conversation exists it docks to the bottom as a boxed input (always at
  the bottom on a phone, next to the keyboard), and BoxHeader takes the toggle
  and the close button. It is the one node in both places: only its flex `order`
  and its look change, so focus, caret and the combobox wiring stay; the owner
  animates the move. While a results list is open the textarea is
  a combobox for it (the rows are picked with the arrow keys through
  aria-activedescendant); HomeAssistantBox owns the keys and the ids.
-->
<script lang="ts">
    import {
        Icon,
        Sparkles,
        PaperAirplane,
        MagnifyingGlass,
        XCircle,
        XMark,
    } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages.js';
    import DescriptionsToggle from '$lib/components/search/DescriptionsToggle.svelte';

    interface Props {
        chatbotName: string;
        /** False: library search only; no assistant wording. */
        aiEnabled?: boolean;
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
        /** A library search is on its way. */
        searching?: boolean;
        /** The descriptions toggle (shown here while the input is the title). */
        fulltext: boolean;
        descriptionsLoading: boolean;
        ontogglefulltext: () => void;
        onclose: () => void;
        onkeydown: (event: KeyboardEvent) => void;
        onsubmit: () => void;
    }
    let {
        chatbotName,
        aiEnabled = true,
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
        searching = false,
        fulltext,
        descriptionsLoading,
        ontogglefulltext,
        onclose,
        onkeydown,
        onsubmit,
    }: Props = $props();

    function clear(): void {
        draft = '';
        inputEl?.focus();
    }
</script>

<form
    class="panel-input-row"
    class:docked
    class:title={!docked}
    data-docked={docked}
    bind:this={formEl}
    onsubmit={(event) => {
        event.preventDefault();
        onsubmit();
    }}>
    <!-- Search until a conversation starts, then the assistant's mark. -->
    <Icon
        src={conversing ? Sparkles : MagnifyingGlass}
        class="panel-input-icon {docked ? 'w-4 h-4' : 'w-5 h-5'}"
        aria-hidden="true" />
    <textarea
        bind:this={inputEl}
        bind:value={draft}
        data-autofocus
        rows="1"
        maxlength={maxLength}
        placeholder={aiEnabled ? m.home_assistant_placeholder() : m.home_searchonly_placeholder()}
        aria-label={aiEnabled
            ? m.home_assistant_label({ name: chatbotName })
            : m.home_searchonly_label()}
        {role}
        aria-expanded={expanded}
        aria-autocomplete={autocomplete}
        aria-controls={controls}
        aria-activedescendant={activedescendant}
        class="slot-input"
        {onkeydown}></textarea>
    {#if !docked}
        {#if searching}
            <span class="loading-spinner loading-spinner-primary w-5 h-5" aria-hidden="true"></span>
        {/if}
        {#if draft.length > 0}
            <button
                type="button"
                class="title-button text-surface-400 hover:text-surface-200"
                aria-label={m.btn_clear_search()}
                data-testid="home-assistant-clear"
                onclick={clear}>
                <Icon src={XCircle} class="w-4 h-4" solid aria-hidden="true" />
            </button>
        {/if}
    {/if}
    <button
        type="submit"
        class="slot-send"
        aria-label={aiEnabled ? m.home_assistant_send() : m.search()}
        disabled={waiting || !draft.trim()}>
        <Icon
            src={aiEnabled ? PaperAirplane : MagnifyingGlass}
            class="w-5 h-5"
            aria-hidden="true" />
    </button>
    {#if !docked}
        <DescriptionsToggle
            fulltextMode={fulltext}
            loading={descriptionsLoading}
            ontoggle={ontogglefulltext} />
        <button
            type="button"
            class="title-button text-surface-400 hover:text-white hover:bg-white/5"
            aria-label={m.home_assistant_close()}
            data-testid="home-assistant-close"
            onclick={onclose}>
            <Icon src={XMark} class="w-5 h-5" aria-hidden="true" />
        </button>
    {/if}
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

    /* The title: the search overlay's header look (tinted band across the top,
       a hairline under it; focus shows on that line instead of a box). The
       panel's padding is pulled back so the band reaches its edges. */
    .panel-input-row.title {
        --pad: var(--panel-pad, 1rem);
        order: -1;
        height: auto;
        min-height: 3.5rem;
        margin: calc(-1 * var(--pad)) calc(-1 * var(--pad)) 0;
        padding: 0.5rem var(--pad);
        gap: 0.5rem;
        border: 0;
        border-bottom: 1px solid rgb(255 255 255 / 0.06);
        border-radius: calc(1rem - 1px) calc(1rem - 1px) 0 0;
        background: rgb(255 255 255 / 0.035);
    }

    .panel-input-row.title:focus-within {
        border-bottom-color: color-mix(in srgb, var(--color-primary-400, #a5b4fc) 60%, transparent);
    }

    .panel-input-row.title .slot-input {
        height: 1.75rem;
        line-height: 1.75rem;
        font-size: 1.125rem;
    }

    @media (min-width: 640px) {
        .panel-input-row.title .slot-input {
            height: 2rem;
            line-height: 2rem;
            font-size: 1.25rem;
        }
    }

    .title-button {
        flex: none;
        display: grid;
        place-items: center;
        width: 2.75rem;
        height: 2.75rem;
        border-radius: 0.5rem;
        transition: color 150ms ease;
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

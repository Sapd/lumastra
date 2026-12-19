<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The panel's header: the assistant's name, "New conversation" (one click, no
  confirmation; for a few seconds after it, "Conversation cleared · Undo" takes
  its place) and the close button.
-->
<script lang="ts">
    import { Icon, Sparkles, XMark } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages.js';

    interface Props {
        chatbotName: string;
        hasMessages: boolean;
        /** The conversation was just cleared and can come back. */
        undoable: boolean;
        onnew: () => void;
        onundo: () => void;
        onclose: () => void;
    }
    let { chatbotName, hasMessages, undoable, onnew, onundo, onclose }: Props = $props();
</script>

<header class="panel-header">
    <span class="flex items-center gap-2 font-semibold min-w-0">
        <Icon src={Sparkles} class="w-5 h-5 text-primary-400 shrink-0" aria-hidden="true" />
        <span class="truncate">{chatbotName}</span>
    </span>
    <span class="flex items-center gap-2 shrink-0">
        {#if undoable}
            <!-- Announced through the panel's persistent live region, not from here. -->
            <span class="text-sm text-surface-300" data-testid="home-assistant-cleared">
                {m.home_assistant_cleared()}
            </span>
            <button
                type="button"
                class="btn btn-sm variant-filled-primary"
                data-testid="home-assistant-undo"
                onclick={onundo}>
                {m.home_assistant_undo()}
            </button>
        {:else if hasMessages}
            <button type="button" class="btn btn-sm variant-ghost-surface" onclick={onnew}>
                {m.home_assistant_new_conversation()}
            </button>
        {/if}
        <button
            type="button"
            class="btn btn-sm variant-ghost-surface p-1"
            aria-label={m.home_assistant_close()}
            onclick={onclose}>
            <Icon src={XMark} class="w-5 h-5" aria-hidden="true" />
        </button>
    </span>
</header>

<style>
    .panel-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        flex: none;
    }
</style>

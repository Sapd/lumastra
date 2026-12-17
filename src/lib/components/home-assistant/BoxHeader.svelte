<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The panel's header: the assistant's name, "New conversation" (which asks
  for a confirmation first) and the close button.
-->
<script lang="ts">
    import { Icon, Sparkles, XMark } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages.js';

    interface Props {
        chatbotName: string;
        confirming: boolean;
        hasMessages: boolean;
        confirmButtonEl?: HTMLButtonElement | null;
        onnew: () => void;
        onconfirm: () => void;
        oncancel: () => void;
        onclose: () => void;
    }
    let {
        chatbotName,
        confirming,
        hasMessages,
        confirmButtonEl = $bindable(null),
        onnew,
        onconfirm,
        oncancel,
        onclose,
    }: Props = $props();
</script>

<header class="panel-header">
    <span class="flex items-center gap-2 font-semibold min-w-0">
        <Icon src={Sparkles} class="w-5 h-5 text-primary-400 shrink-0" aria-hidden="true" />
        <span class="truncate">{chatbotName}</span>
    </span>
    <span class="flex items-center gap-2 shrink-0">
        {#if confirming}
            <span class="text-sm text-surface-300">
                {m.home_assistant_new_confirm()}
            </span>
            <button
                type="button"
                class="btn btn-sm variant-filled-primary"
                bind:this={confirmButtonEl}
                onclick={onconfirm}>
                {m.confirm()}
            </button>
            <button type="button" class="btn btn-sm variant-ghost-surface" onclick={oncancel}>
                {m.cancel()}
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

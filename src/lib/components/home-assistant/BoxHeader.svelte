<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The panel's header: the assistant's name, "New conversation" (one click, no
  confirmation; for a few seconds after it, "Conversation cleared · Undo" takes
  its place), the descriptions toggle while results are on screen, and the close
  button. While the input is the panel's title (BoxComposer, the search look) the
  header is `bare`: only the "Conversation cleared · Undo" line, when there is one;
  the title row has the toggle and the close button.
-->
<script lang="ts">
    import { Icon, Sparkles, MagnifyingGlass, XMark } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages.js';
    import DescriptionsToggle from '$lib/components/search/DescriptionsToggle.svelte';

    interface Props {
        chatbotName: string;
        /** False: library search only; the title is "Search", not the assistant's name. */
        aiEnabled?: boolean;
        /** The input is the title: no name, no toggle, no close button here. */
        bare?: boolean;
        /** The descriptions toggle; omitted: none. */
        descriptions?: { on: boolean; loading: boolean; ontoggle: () => void };
        hasMessages: boolean;
        /** The conversation was just cleared and can come back. */
        undoable: boolean;
        onnew: () => void;
        onundo: () => void;
        onclose: () => void;
    }
    let {
        chatbotName,
        aiEnabled = true,
        bare = false,
        descriptions,
        hasMessages,
        undoable,
        onnew,
        onundo,
        onclose,
    }: Props = $props();
</script>

{#if !bare || undoable}
    <header class="panel-header" class:bare>
        {#if !bare}
            <span class="flex items-center gap-2 font-semibold min-w-0">
                <Icon
                    src={aiEnabled ? Sparkles : MagnifyingGlass}
                    class="w-5 h-5 text-primary-400 shrink-0"
                    aria-hidden="true" />
                <span class="truncate">
                    {aiEnabled ? chatbotName : m.home_searchonly_label()}
                </span>
            </span>
        {/if}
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
            {#if !bare && descriptions}
                <DescriptionsToggle
                    fulltextMode={descriptions.on}
                    loading={descriptions.loading}
                    ontoggle={descriptions.ontoggle} />
            {/if}
            {#if !bare}
                <button
                    type="button"
                    class="btn btn-sm variant-ghost-surface p-1"
                    aria-label={m.home_assistant_close()}
                    onclick={onclose}>
                    <Icon src={XMark} class="w-5 h-5" aria-hidden="true" />
                </button>
            {/if}
        </span>
    </header>
{/if}

<style>
    .panel-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        flex: none;
    }

    .panel-header.bare {
        justify-content: flex-end;
    }
</style>

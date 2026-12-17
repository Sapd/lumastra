<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  A few library results above the input while a conversation is on screen:
  the draft looks like a title, so the matching rows are one click away, and
  Enter still sends the text to the assistant. HomeAssistantBox owns the
  search and the keyboard (the input stays focused; rows are picked with the
  arrow keys through aria-activedescendant).
-->
<script lang="ts">
    import * as m from '$lib/paraglide/messages.js';
    import type { SearchResultItem } from '$lib/api/content';
    import BoxResultRow from './BoxResultRow.svelte';

    interface Props {
        query: string;
        chatbotName: string;
        results: readonly SearchResultItem[];
        activeIndex: number;
        listboxId: string;
        optionId: (index: number) => string;
        onopen: (item: SearchResultItem) => void;
        onplay: (item: SearchResultItem) => void;
    }
    let { query, chatbotName, results, activeIndex, listboxId, optionId, onopen, onplay }: Props =
        $props();
</script>

<div class="strip" data-testid="home-assistant-strip">
    <ul
        id={listboxId}
        class="flex flex-col gap-1.5"
        role="listbox"
        aria-label={m.home_search_strip_label()}>
        {#each results as item, index (item.type + item.id)}
            <BoxResultRow
                {item}
                {query}
                id={optionId(index)}
                active={index === activeIndex}
                {onopen}
                {onplay} />
        {/each}
    </ul>
    <p class="hint">{m.home_search_enter_hint_follow_up({ name: chatbotName })}</p>
</div>

<style>
    .strip {
        flex: none;
        max-height: 40%;
        overflow-y: auto;
        padding-bottom: 0.5rem;
    }

    .hint {
        margin-top: 0.375rem;
        font-size: 0.75rem;
        color: var(--color-surface-300);
    }
</style>

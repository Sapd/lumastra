<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The episodes of the series the user follows, soonest first: series and
  episode, the real episode title when there is one, the day in the user's
  language and a Play link for an episode that is already in the library.

  Titles come from the library and the day text from the server; both are
  rendered as text only, and the Play link is checked before it is followed.
-->
<script lang="ts">
    import * as m from '$lib/paraglide/messages.js';
    import { resolve } from '$lib/paths';
    import type { AssistantReleasesBlock } from '$lib/schemas/assistant-ui.js';
    import { isSafeAssistantHref } from './assistant-ui-text.js';

    interface Props {
        items: AssistantReleasesBlock['items'];
    }
    let { items }: Props = $props();
</script>

<ul
    class="flex flex-col gap-2"
    aria-label={m.assistant_releases_label()}
    data-testid="assistant-releases-list">
    {#each items as item, index (`${item.date}-${item.series}-${item.episode}-${index}`)}
        <li
            class="flex items-center gap-3 rounded-lg bg-surface-800 p-3"
            data-testid="assistant-release-item">
            <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-semibold text-surface-50">
                    {item.series}
                    <span class="font-normal text-surface-300">{item.episode}</span>
                </p>
                {#if item.title}
                    <p class="truncate text-xs text-surface-300">{item.title}</p>
                {/if}
            </div>
            <span
                class="shrink-0 text-xs text-surface-300 first-letter:uppercase"
                data-testid="assistant-release-day">
                {item.day}
            </span>
            {#if item.href && isSafeAssistantHref('play', item.href)}
                <a
                    href={resolve(item.href)}
                    class="btn btn-sm variant-filled-primary shrink-0"
                    aria-label={m.assistant_play_title({ title: `${item.series} ${item.episode}` })}
                    data-testid="assistant-release-play">
                    {m.assistant_releases_play()}
                </a>
            {/if}
        </li>
    {/each}
</ul>

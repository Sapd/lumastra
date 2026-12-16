<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  One TV guide entry: channel logo and name, programme, day and time in the
  user's own locale and time zone, a LIVE badge and a "Watch live" link while
  it is on.

  Titles and channel names come from a guide feed: they are rendered as text
  only, and the watch link is checked before it is followed.
-->
<script lang="ts">
    import * as m from '$lib/paraglide/messages.js';
    import { getLocale } from '$lib/paraglide/runtime.js';
    import { resolve } from '$lib/paths';
    import type { AssistantGuideBlock } from '$lib/schemas/assistant-ui.js';
    import { markLogoFailed, usableLogo } from '$lib/components/livetv/failed-logos.svelte.js';
    import { isSafeAssistantHref } from './assistant-ui-text.js';

    type GuideItem = AssistantGuideBlock['items'][number];
    interface Props {
        item: GuideItem;
        /** Injected for tests; defaults to the current time. */
        now?: number;
    }
    let { item, now = Date.now() }: Props = $props();

    const start = $derived(new Date(item.start));
    const end = $derived(new Date(item.end));
    const live = $derived(start.getTime() <= now && now < end.getTime());
    const over = $derived(end.getTime() <= now);
    const channel = $derived(item.channels[0]);
    const watchHref = $derived(channel ? `/watch/${encodeURIComponent(channel.id)}` : '');

    const timeOptions: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
    const dayLabel = $derived.by(() => {
        const locale = getLocale();
        const startOfDay = (d: Date): number =>
            new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        const days = Math.round((startOfDay(start) - startOfDay(new Date(now))) / 86_400_000);
        if (Math.abs(days) <= 1) {
            const word = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(
                days,
                'day',
            );
            return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
        }
        return start.toLocaleDateString(locale, {
            weekday: 'long',
            day: 'numeric',
            month: 'short',
        });
    });
    const when = $derived(
        `${dayLabel}, ${start.toLocaleTimeString(getLocale(), timeOptions)}–${end.toLocaleTimeString(getLocale(), timeOptions)}`,
    );
</script>

<article
    class="flex items-center gap-3 rounded-lg bg-surface-800 p-3"
    class:opacity-60={over}
    data-testid="assistant-guide-card">
    {#if channel}
        {@const logo = usableLogo(channel.logoHref)}
        {#if logo}
            <img
                src={logo}
                alt=""
                class="h-10 w-10 shrink-0 rounded bg-surface-900 object-contain p-1"
                loading="lazy"
                onerror={() => markLogoFailed(logo)} />
        {:else}
            <div
                class="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-surface-700 text-sm font-bold text-white"
                aria-hidden="true">
                {channel.name.charAt(0).toUpperCase()}
            </div>
        {/if}
    {/if}
    <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-semibold text-surface-50">{item.title}</p>
        <p class="truncate text-xs text-surface-300">
            {#if channel}<span data-testid="assistant-guide-channel">{channel.name}</span>{/if}
            {#if item.channels.length > 1}
                <span> +{item.channels.length - 1}</span>
            {/if}
        </p>
        <p class="truncate text-xs text-surface-400" data-testid="assistant-guide-when">{when}</p>
    </div>
    {#if item.repeat}
        <span
            class="shrink-0 rounded bg-surface-600 px-1.5 py-0.5 text-xs font-semibold text-surface-100"
            data-testid="assistant-guide-repeat">
            {m.assistant_guide_repeat()}
        </span>
    {/if}
    {#if live}
        <span
            class="rounded bg-error-500 px-1.5 py-0.5 text-xs font-bold text-white"
            data-testid="assistant-guide-live">
            {m.livetv_live_now()}
        </span>
        {#if channel && isSafeAssistantHref('play', watchHref)}
            <a
                href={resolve(watchHref)}
                class="btn btn-sm variant-filled-primary shrink-0"
                data-testid="assistant-guide-watch">
                {m.assistant_guide_watch_live()}
            </a>
        {/if}
    {/if}
</article>

<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  Home page: a Live TV programme the viewer probably wants, on now or within
  two hours (a match of their club, their league, a show they watch, their
  usual channel at this time). One prominent card, a second smaller one when
  there is another pick. The picks are computed on the server; this only
  shows them, keeps the time line current and lets the viewer dismiss one.

  Titles, descriptions and channel names come from a guide feed: rendered as
  text only.
-->
<script lang="ts">
    import { onMount } from 'svelte';
    import { Icon, XMark, PlayCircle } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages.js';
    import { getLocale } from '$lib/paraglide/runtime.js';
    import { resolve } from '$lib/paths';
    import { getLiveTvPicks, dismissLiveTvPick } from '$lib/api/livetv-picks.js';
    import type { LiveTvPick } from '$lib/schemas/livetv-picks.js';
    import { markLogoFailed, usableLogo } from './failed-logos.svelte.js';
    import { pickTimeLabel } from './livetv-pick-time.js';
    import { toasts } from '$lib/stores/toast.store';

    interface Props {
        /** Server-rendered picks; null means fetch them. */
        initialPicks?: LiveTvPick[] | null;
        /** Injected for tests; defaults to the current time. */
        now?: number;
        /** Turn off the client refresh (tests). */
        refresh?: boolean;
    }
    let { initialPicks = null, now: fixedNow, refresh = true }: Props = $props();

    // svelte-ignore state_referenced_locally
    let picks = $state<LiveTvPick[]>(initialPicks ?? []);
    let clock = $state(Date.now());
    const now = $derived(fixedNow ?? clock);
    const shown = $derived(picks.filter((p) => new Date(p.end).getTime() > now).slice(0, 2));
    const locale = $derived(getLocale());

    async function load(): Promise<void> {
        // A failed refresh keeps what is on screen.
        const { data } = await getLiveTvPicks().catch(() => ({ data: null }));
        if (data) picks = data.picks;
    }

    onMount(() => {
        if (!refresh) return;
        if (initialPicks === null) void load();
        const tick = setInterval(() => (clock = Date.now()), 30_000);
        const reload = setInterval(() => void load(), 5 * 60_000);
        return () => {
            clearInterval(tick);
            clearInterval(reload);
        };
    });

    async function dismiss(pick: LiveTvPick): Promise<void> {
        const before = picks;
        picks = picks.filter((p) => !(p.titleKey === pick.titleKey && p.start === pick.start));
        const { error } = await dismissLiveTvPick(pick.titleKey, pick.start).catch(() => ({
            error: 'network',
        }));
        if (error) {
            picks = before;
            toasts.error(m.livetv_picks_dismiss_failed(), {
                diagnosticKey: 'livetv-picks-dismiss',
            });
        }
    }

    function reasonText(pick: LiveTvPick): string {
        switch (pick.reason) {
            case 'club':
                return m.livetv_picks_reason_club({ club: pick.reasonLabel ?? '' });
            case 'competition':
                return m.livetv_picks_reason_competition({
                    competition: pick.reasonLabel ?? pick.competition ?? '',
                });
            case 'show':
                return m.livetv_picks_reason_show();
            default:
                return m.livetv_picks_reason_slot();
        }
    }

    function watchHref(pick: LiveTvPick): string {
        return resolve(`/watch/${encodeURIComponent(pick.channel.id)}`);
    }
</script>

{#if shown.length > 0}
    <section aria-label={m.livetv_picks_heading()} data-testid="livetv-picks">
        {#each shown as pick, index (`${pick.titleKey}|${pick.start}`)}
            {@const time = pickTimeLabel(
                { start: pick.start, end: pick.end, isMatch: !!(pick.home && pick.away) },
                now,
                locale,
            )}
            {@const logo = usableLogo(pick.channel.logoHref)}
            {#if index === 0}
                <article
                    class="relative flex flex-col gap-4 overflow-hidden rounded-xl border border-surface-700/60 bg-surface-800/90 p-4 backdrop-blur-sm sm:flex-row sm:items-center sm:p-5"
                    data-testid="livetv-pick-main">
                    <div class="flex items-center gap-4 sm:contents">
                        {#if logo}
                            <img
                                src={logo}
                                alt=""
                                class="h-16 w-16 shrink-0 rounded-lg bg-surface-900 object-contain p-1.5 sm:h-20 sm:w-20"
                                onerror={() => markLogoFailed(logo)} />
                        {:else}
                            <div
                                class="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-surface-700 text-2xl font-bold text-white sm:h-20 sm:w-20"
                                aria-hidden="true">
                                {pick.channel.name.charAt(0).toUpperCase()}
                            </div>
                        {/if}
                        <div class="min-w-0 flex-1">
                            <p
                                class="text-xs font-semibold uppercase tracking-wide text-primary-400">
                                {m.livetv_picks_heading()} · {reasonText(pick)}
                            </p>
                            <h2
                                class="mt-1 line-clamp-2 text-lg font-bold text-surface-50 sm:text-xl"
                                data-testid="livetv-pick-title">
                                {#if pick.home && pick.away}
                                    {m.livetv_picks_match({ home: pick.home, away: pick.away })}
                                {:else}
                                    {pick.title}
                                {/if}
                            </h2>
                            {#if pick.home && pick.away && pick.competition}
                                <p class="truncate text-sm text-surface-300">{pick.competition}</p>
                            {/if}
                            <p
                                class="mt-1 flex items-center gap-2 text-sm text-surface-200"
                                data-testid="livetv-pick-time">
                                {#if time.live}
                                    <span
                                        class="rounded bg-error-500 px-1.5 py-0.5 text-xs font-bold uppercase text-white">
                                        {m.livetv_picks_live_badge()}
                                    </span>
                                {/if}
                                <span>{time.text}</span>
                                <span class="text-surface-400">· {pick.channel.name}</span>
                            </p>
                            {#if pick.description}
                                <p class="mt-1 line-clamp-2 text-sm text-surface-400">
                                    {pick.description}
                                </p>
                            {/if}
                        </div>
                    </div>
                    <div class="flex shrink-0 items-center gap-2 sm:pr-8">
                        <a
                            href={watchHref(pick)}
                            class="btn variant-filled-primary flex items-center gap-2"
                            data-testid="livetv-pick-watch">
                            <Icon src={PlayCircle} class="h-5 w-5" aria-hidden="true" />
                            <span class="truncate">
                                {m.livetv_picks_watch_on({ channel: pick.channel.name })}
                            </span>
                        </a>
                    </div>
                    <button
                        type="button"
                        class="absolute right-2 top-2 rounded p-1 text-surface-400 hover:bg-surface-700 hover:text-surface-100"
                        aria-label={m.livetv_picks_dismiss()}
                        title={m.livetv_picks_dismiss()}
                        data-testid="livetv-pick-dismiss"
                        onclick={() => dismiss(pick)}>
                        <Icon src={XMark} class="h-5 w-5" aria-hidden="true" />
                    </button>
                </article>
            {:else}
                <article
                    class="mt-2 flex items-center gap-3 rounded-lg bg-surface-800/70 px-3 py-2"
                    data-testid="livetv-pick-secondary">
                    {#if logo}
                        <img
                            src={logo}
                            alt=""
                            class="h-9 w-9 shrink-0 rounded bg-surface-900 object-contain p-1"
                            loading="lazy"
                            onerror={() => markLogoFailed(logo)} />
                    {/if}
                    <div class="min-w-0 flex-1">
                        <p class="truncate text-sm font-semibold text-surface-100">
                            {#if pick.home && pick.away}
                                {m.livetv_picks_match({ home: pick.home, away: pick.away })}
                            {:else}
                                {pick.title}
                            {/if}
                        </p>
                        <p class="truncate text-xs text-surface-400">
                            {time.text} · {pick.channel.name}
                        </p>
                    </div>
                    <a
                        href={watchHref(pick)}
                        class="btn btn-sm variant-soft-primary shrink-0"
                        aria-label={m.livetv_picks_watch_on({ channel: pick.channel.name })}>
                        <Icon src={PlayCircle} class="h-4 w-4" aria-hidden="true" />
                    </a>
                    <button
                        type="button"
                        class="shrink-0 rounded p-1 text-surface-400 hover:bg-surface-700 hover:text-surface-100"
                        aria-label={m.livetv_picks_dismiss()}
                        title={m.livetv_picks_dismiss()}
                        onclick={() => dismiss(pick)}>
                        <Icon src={XMark} class="h-4 w-4" aria-hidden="true" />
                    </button>
                </article>
            {/if}
        {/each}
    </section>
{/if}

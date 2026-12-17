<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The season/episode drill-in under a series result, in place of the result
  list: a back row ("‹ Series / Season 2"), then the seasons or the episodes.
  Presentation only: BoxDrill owns the loading and the picked row, the input
  owns the keys (one combobox, the rows are picked with aria-activedescendant,
  so the buttons here are pointer targets: tabindex -1).
-->
<script lang="ts">
    import { Icon, Check, ChevronLeft, ChevronRight, Play } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages.js';
    import type { SearchResultItem } from '$lib/api/content';
    import type { DrillEpisode, DrillSeason } from './box-drill';
    import { DRILL_ID, drillOptionId, type BoxDrill } from './box-drill.svelte.js';

    interface Props {
        drill: BoxDrill;
        onback: () => void;
        onseason: (season: DrillSeason) => void;
        onopen: (item: SearchResultItem) => void;
        onplay: (item: SearchResultItem) => void;
        onretry: () => void;
    }
    let { drill, onback, onseason, onopen, onplay, onretry }: Props = $props();

    const level = $derived(drill.level === 'episodes' ? 'episodes' : 'seasons');
    const seasonName = (season: DrillSeason): string =>
        season.number === 0
            ? m.home_drill_specials()
            : m.home_drill_season({ number: season.number });
    const countLabel = (count: number): string =>
        count === 1 ? m.home_drill_episodes_one() : m.home_drill_episodes_many({ count });
    const asSeason = (row: DrillSeason | DrillEpisode): DrillSeason => row as DrillSeason;
    const asEpisode = (row: DrillSeason | DrillEpisode): DrillEpisode => row as DrillEpisode;
</script>

<div class="drill" data-testid="home-assistant-drill">
    <!-- Always mounted, filled when a level has loaded: a region that is inserted
         already filled is not reliably announced. -->
    <div class="sr-only" role="status" aria-live="polite" data-testid="home-assistant-drill-live">
        {drill.announcement}
    </div>

    <button
        type="button"
        class="crumb"
        tabindex="-1"
        data-testid="home-assistant-drill-back"
        aria-label={m.home_drill_back_to({ title: drill.series?.title ?? '' })}
        onclick={onback}>
        <Icon src={ChevronLeft} class="h-4 w-4 shrink-0" aria-hidden="true" />
        <span class="crumb-text" data-testid="home-assistant-drill-crumb">
            {drill.series?.title}{#if drill.level === 'episodes' && drill.season}
                <span class="crumb-sep" aria-hidden="true"> / </span>{seasonName(drill.season)}{/if}
        </span>
    </button>

    <ul
        id={DRILL_ID}
        class="rows"
        role="listbox"
        aria-label={drill.label}
        aria-busy={drill.status === 'loading'}
        data-testid="home-assistant-drill-rows">
        {#if drill.status === 'loading'}
            {#each [0, 1, 2] as n (n)}
                <li
                    class="skeleton"
                    role="presentation"
                    aria-hidden="true"
                    data-testid="home-assistant-drill-skeleton">
                </li>
            {/each}
        {:else}
            {#each drill.rows as row, index (row.id)}
                {#if level === 'seasons'}
                    {@const season = asSeason(row)}
                    {@const fraction =
                        season.episodeCount > 0 ? season.watchedCount / season.episodeCount : 0}
                    <!-- svelte-ignore a11y_click_events_have_key_events -->
                    <li
                        id={drillOptionId('seasons', index)}
                        role="option"
                        aria-selected={index === drill.active}
                        class="row"
                        class:active={index === drill.active}
                        data-testid="home-assistant-drill-season"
                        onclick={() => onseason(season)}>
                        <span class="min-w-0 flex-1">
                            <span class="row-title block truncate font-medium">
                                {seasonName(season)}
                            </span>
                            <span class="meta">
                                <span>{countLabel(season.episodeCount)}</span>
                                {#if season.watchedCount > 0}
                                    <span aria-hidden="true">·</span>
                                    <span
                                        class="tabular-nums"
                                        data-testid="home-assistant-drill-progress">
                                        {m.home_drill_watched({
                                            watched: season.watchedCount,
                                            total: season.episodeCount,
                                        })}
                                    </span>
                                {/if}
                            </span>
                            <span class="bar" aria-hidden="true">
                                <span class="bar-fill" style:width="{Math.round(fraction * 100)}%"
                                ></span>
                            </span>
                        </span>
                        <Icon src={ChevronRight} class="chevron h-4 w-4" aria-hidden="true" />
                    </li>
                {:else}
                    {@const episode = asEpisode(row)}
                    <!-- svelte-ignore a11y_click_events_have_key_events -->
                    <li
                        id={drillOptionId('episodes', index)}
                        role="option"
                        aria-selected={index === drill.active}
                        aria-disabled={!episode.playable}
                        aria-keyshortcuts={episode.playable
                            ? 'Control+Enter Meta+Enter'
                            : undefined}
                        class="row"
                        class:active={index === drill.active}
                        class:dim={!episode.playable}
                        data-testid="home-assistant-drill-episode"
                        onclick={() => onopen(episode.item)}>
                        <span class="code tabular-nums">E{episode.number}</span>
                        <span class="min-w-0 flex-1">
                            <span class="row-title block truncate font-medium">
                                {episode.title}
                            </span>
                            <span class="meta">
                                {#if episode.durationMs}
                                    <span class="tabular-nums">
                                        {m.modal_extras_runtime_min({
                                            minutes: Math.max(
                                                1,
                                                Math.round(episode.durationMs / 60000),
                                            ),
                                        })}
                                    </span>
                                {/if}
                                {#if !episode.playable}
                                    <span class="badge">{m.home_drill_no_file()}</span>
                                {/if}
                            </span>
                        </span>
                        {#if episode.watched}
                            <span class="watched" data-testid="home-assistant-drill-watched">
                                <Icon src={Check} class="h-4 w-4" aria-hidden="true" />
                                <span class="sr-only">{m.home_drill_watched_episode()}</span>
                            </span>
                        {/if}
                        {#if episode.playable}
                            <button
                                type="button"
                                class="play"
                                tabindex="-1"
                                data-testid="home-assistant-drill-play"
                                aria-label={m.home_search_play({ title: episode.title })}
                                title={m.home_search_play({ title: episode.title })}
                                onclick={(event) => {
                                    event.stopPropagation();
                                    onplay(episode.item);
                                }}>
                                <Icon src={Play} class="h-4 w-4" aria-hidden="true" />
                            </button>
                        {/if}
                    </li>
                {/if}
            {/each}
        {/if}
    </ul>

    {#if drill.status === 'error' || drill.status === 'unavailable'}
        <div class="state" role="alert" data-testid="home-assistant-drill-error">
            <span>
                {drill.status === 'unavailable' ? m.home_drill_unavailable() : m.home_drill_error()}
            </span>
            {#if drill.status === 'error'}
                <button
                    type="button"
                    class="retry"
                    tabindex="-1"
                    data-testid="home-assistant-drill-retry"
                    onclick={onretry}>
                    {m.home_drill_retry()}
                </button>
            {/if}
        </div>
    {:else if drill.status === 'ready' && drill.rows.length === 0}
        <p class="state" data-testid="home-assistant-drill-empty">{m.home_drill_empty()}</p>
    {/if}
</div>

<style>
    .drill {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
    }

    .crumb {
        display: flex;
        align-items: center;
        gap: 0.25rem;
        align-self: flex-start;
        min-height: 2.25rem;
        max-width: 100%;
        padding: 0 0.5rem 0 0.25rem;
        border-radius: 0.5rem;
        font-size: 0.8125rem;
        color: var(--color-primary-300);
    }

    .crumb:hover {
        background: rgb(255 255 255 / 0.05);
    }

    .crumb-text {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .crumb-sep {
        color: var(--color-surface-400);
    }

    .rows {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
    }

    .row {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.5rem 0.625rem;
        border-radius: 0.75rem;
        border: 1px solid rgb(255 255 255 / 0.05);
        background: rgb(255 255 255 / 0.025);
        cursor: pointer;
        transition: background-color 150ms ease;
    }

    .row:hover {
        background: rgb(255 255 255 / 0.045);
    }

    .row.active {
        background: rgb(99 102 241 / 0.16);
        border-color: rgb(129 140 248 / 0.45);
    }

    .row.dim {
        opacity: 0.55;
    }

    .row :global(.chevron) {
        flex: none;
        color: var(--color-surface-400);
    }

    .code {
        flex: none;
        min-width: 2.25rem;
        font-size: 0.8125rem;
        color: var(--color-surface-300);
    }

    .meta {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.25rem 0.5rem;
        font-size: 0.75rem;
        color: var(--color-surface-300);
    }

    .badge {
        padding: 0 0.375rem;
        border-radius: 9999px;
        background: rgb(255 255 255 / 0.06);
        font-size: 0.6875rem;
    }

    .bar {
        display: block;
        height: 0.1875rem;
        margin-top: 0.375rem;
        border-radius: 9999px;
        background: rgb(255 255 255 / 0.08);
        overflow: hidden;
    }

    .bar-fill {
        display: block;
        height: 100%;
        background: rgb(129 140 248);
    }

    .watched {
        display: flex;
        flex: none;
        color: rgb(134 239 172);
    }

    .play {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 2.25rem;
        height: 2.25rem;
        border-radius: 9999px;
        background: rgb(99 102 241 / 0.9);
        color: white;
    }

    .play:hover {
        background: rgb(129 140 248);
    }

    .skeleton {
        height: 3.25rem;
        border-radius: 0.75rem;
        background: rgb(255 255 255 / 0.04);
        animation: drill-pulse 1.2s ease-in-out infinite;
    }

    .state {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        font-size: 0.875rem;
        color: var(--color-surface-300);
    }

    .retry {
        color: var(--color-primary-300);
    }

    .retry:hover {
        text-decoration: underline;
    }

    @keyframes drill-pulse {
        50% {
            opacity: 0.5;
        }
    }

    /* 44px hit area for a fingertip. */
    @media (pointer: coarse) {
        .crumb,
        .retry {
            min-height: 2.75rem;
        }
    }

    @media (min-width: 1440px) {
        .row-title {
            font-size: 1.0625rem;
        }

        .meta {
            font-size: 0.8125rem;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .row {
            transition: none;
        }

        .skeleton {
            animation: none;
        }
    }
</style>

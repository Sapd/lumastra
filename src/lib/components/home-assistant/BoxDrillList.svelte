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
    import { nextUpEpisodeId } from './box-drill';
    import { episodeStill } from './box-result-poster';
    import { getCategoryIcon } from '$lib/constants/search-categories';
    import ResultPoster from './ResultPoster.svelte';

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
    // Over ALL episodes of the season, not the ones the typed filter leaves.
    const nextUpId = $derived(nextUpEpisodeId(drill.episodes));
    const episodeIcon = getCategoryIcon('episode');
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
        title={m.home_drill_back()}
        onclick={onback}>
        <Icon src={ChevronLeft} class="h-5 w-5 shrink-0" aria-hidden="true" />
        <span class="crumb-text" data-testid="home-assistant-drill-crumb">
            {drill.series?.title}{#if drill.level === 'episodes' && drill.season}
                <span class="crumb-sep" aria-hidden="true"> / </span><span class="crumb-level">
                    {seasonName(drill.season)}
                </span>{/if}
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
                    {@const still = episodeStill(episode.item)}
                    {@const isNext = episode.id === nextUpId}
                    {@const percent = Math.round(episode.progress * 100)}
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
                        class:next-up={isNext}
                        data-testid="home-assistant-drill-episode"
                        data-next-up={isNext}
                        onclick={() => onopen(episode.item)}>
                        <span class="still-wrap">
                            <ResultPoster
                                class="still"
                                src={still.src}
                                color={still.color}
                                tint="text-surface-400"
                                icon={episodeIcon} />
                            {#if episode.watched}
                                <span class="watched" data-testid="home-assistant-drill-watched">
                                    <Icon src={Check} class="h-3.5 w-3.5" aria-hidden="true" />
                                    <span class="sr-only">{m.home_drill_watched_episode()}</span>
                                </span>
                            {/if}
                            {#if episode.progress > 0}
                                <span
                                    class="still-bar"
                                    role="img"
                                    aria-label={m.home_drill_percent_watched({ percent })}
                                    data-testid="home-assistant-drill-episode-progress">
                                    <span class="still-bar-fill" style:width="{percent}%"></span>
                                </span>
                            {/if}
                        </span>
                        <span class="min-w-0 flex-1">
                            <span class="row-title block truncate font-medium">
                                <span class="code tabular-nums">E{episode.number}</span>
                                {episode.title}
                            </span>
                            <span class="meta">
                                {#if episode.progress > 0}
                                    <span
                                        class="badge badge-next"
                                        data-testid="home-assistant-drill-continue">
                                        {m.home_drill_continue()}
                                    </span>
                                {:else if isNext}
                                    <span
                                        class="badge badge-next"
                                        data-testid="home-assistant-drill-next-up">
                                        {m.home_drill_next_up()}
                                    </span>
                                {/if}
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

    /* The way back, and the biggest thing in the drill: a pill, not a caption. */
    .crumb {
        display: flex;
        align-items: center;
        gap: 0.25rem;
        align-self: flex-start;
        min-height: 2.5rem;
        max-width: 100%;
        padding: 0 0.875rem 0 0.375rem;
        border-radius: 9999px;
        border: 1px solid rgb(129 140 248 / 0.3);
        background: rgb(99 102 241 / 0.1);
        font-size: 1rem;
        font-weight: 600;
        color: var(--color-primary-200);
        transition: background-color 150ms ease;
    }

    .crumb:hover {
        background: rgb(99 102 241 / 0.2);
    }

    .crumb-level {
        color: white;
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
        margin-right: 0.25rem;
        font-size: 0.8125rem;
        font-weight: 400;
        color: var(--color-surface-300);
    }

    /* A 16:9 still; the slot is reserved before the picture arrives. */
    .still-wrap {
        position: relative;
        flex: none;
        width: 7.5rem;
    }

    .still-wrap :global(.still) {
        width: 100%;
        aspect-ratio: 16 / 9;
    }

    .still-bar {
        position: absolute;
        inset: auto 0 0 0;
        height: 0.25rem;
        background: rgb(0 0 0 / 0.55);
        border-radius: 0 0 0.375rem 0.375rem;
        overflow: hidden;
    }

    .still-bar-fill {
        display: block;
        height: 100%;
        background: rgb(129 140 248);
    }

    /* Next up: the row the eye should land on. */
    .row.next-up:not(.active) {
        border-color: rgb(129 140 248 / 0.3);
        background: rgb(99 102 241 / 0.07);
    }

    .badge-next {
        background: rgb(99 102 241 / 0.25);
        color: var(--color-primary-200);
        font-weight: 600;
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
        position: absolute;
        top: 0.25rem;
        right: 0.25rem;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 1.25rem;
        height: 1.25rem;
        border-radius: 9999px;
        background: rgb(22 101 52 / 0.9);
        color: rgb(187 247 208);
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
        .still-wrap {
            width: 9rem;
        }

        .row-title {
            font-size: 1.0625rem;
        }

        .meta {
            font-size: 0.8125rem;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .row,
        .crumb {
            transition: none;
        }

        .skeleton {
            animation: none;
        }
    }
</style>

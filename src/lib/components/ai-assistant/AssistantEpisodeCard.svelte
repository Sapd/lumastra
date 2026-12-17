<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The card of ONE episode in an answer: a wide 16:9 frame (the episode still,
  or the seek-preview frame at the place the user stopped), a progress bar,
  "S29 E6 · Title · 13 min left" and a Play/Continue button. With the pointer
  on a hover-capable screen the frame follows the pointer through the episode;
  leaving it restores the resume frame. Touch gets the static frame only.

  `compact`: a row with a small still, for several episodes in one answer.
  Everything shown comes from the server's validated card; titles are text.
-->
<script lang="ts">
    import * as m from '$lib/paraglide/messages.js';
    import { getCatalogThumbUrl } from '$lib/utils/image-utils';
    import type { RecommendedMovie } from '$lib/types/assistant';
    import {
        cssUrl,
        frameForTime,
        loadManifest,
        preloadSheet,
        timeForRatio,
        type TrickplayFrame,
    } from './episode-trickplay';
    import type { TrickplayManifestResponse } from '$lib/schemas/playback-trickplay';

    interface Props {
        movie: RecommendedMovie;
        compact?: boolean;
        onplay?: (detail: { movie: RecommendedMovie }) => void;
        onopen?: (detail: { movie: RecommendedMovie }) => void;
    }
    let { movie, compact = false, onplay, onopen }: Props = $props();

    const episode = $derived(movie.episode!);
    const code = $derived(`S${episode.seasonNumber} E${episode.episodeNumber}`);
    const what = $derived([code, episode.title].filter(Boolean).join(' · '));
    const resume = $derived(episode.resumeSeconds ?? 0);
    const duration = $derived(episode.runtimeSeconds ?? 0);
    const minutesLeft = $derived(
        resume > 0 && duration > resume ? Math.max(1, Math.round((duration - resume) / 60)) : 0,
    );
    const runtimeMinutes = $derived(duration > 0 ? Math.max(1, Math.round(duration / 60)) : 0);
    const timeText = $derived(
        minutesLeft
            ? m.assistant_episode_left({ minutes: minutesLeft })
            : runtimeMinutes
              ? m.assistant_episode_runtime({ minutes: runtimeMinutes })
              : '',
    );
    const line = $derived([what, timeText].filter(Boolean).join(' · '));
    const label = $derived(
        [
            `${episode.seriesTitle} ${code}`,
            episode.title,
            minutesLeft ? m.assistant_episode_left_long({ minutes: minutesLeft }) : '',
        ]
            .filter(Boolean)
            .join(', '),
    );
    const playLabel = $derived(
        resume > 0
            ? m.assistant_episode_continue_label({ what: label })
            : m.assistant_play_card({ title: label }),
    );
    const percent = $derived(
        resume > 0 && duration > 0 ? Math.min(100, Math.max(0, (resume / duration) * 100)) : 0,
    );

    let stillFailed = $state(false);
    let manifest = $state<TrickplayManifestResponse | null>(null);
    let frame = $state<TrickplayFrame | null>(null);
    let scrubbing = $state(false);
    let token = 0;

    /** Shows the frame for `seconds` once its sheet is in the browser cache. */
    async function show(seconds: number): Promise<void> {
        if (!manifest) return;
        const next = frameForTime(manifest, seconds);
        const mine = ++token;
        if (!next) {
            frame = null;
            return;
        }
        const ok = await preloadSheet(next.href);
        if (mine === token) frame = ok ? next : null;
    }

    async function ensureManifest(): Promise<boolean> {
        if (manifest) return true;
        if (!episode.trickplayWidth) return false;
        manifest = await loadManifest(episode.id, episode.trickplayWidth);
        return manifest !== null;
    }

    // The frame where the user stopped, instead of the still.
    $effect(() => {
        if (compact || resume <= 0 || !episode.trickplayWidth) return;
        void ensureManifest().then((ok) => {
            if (ok) void show(resume);
        });
    });

    const canScrub = (event: PointerEvent): boolean =>
        !compact &&
        event.pointerType === 'mouse' &&
        typeof matchMedia === 'function' &&
        matchMedia('(hover: hover)').matches &&
        Boolean(episode.trickplayWidth);

    async function onpointerenter(event: PointerEvent): Promise<void> {
        if (!canScrub(event)) return;
        scrubbing = true;
        await ensureManifest();
    }

    function onpointermove(event: PointerEvent): void {
        if (!scrubbing || !manifest) return;
        const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
        if (box.width <= 0) return;
        const total =
            duration > 0 ? duration : (manifest.thumbnailCount * manifest.intervalMs) / 1000;
        void show(timeForRatio((event.clientX - box.left) / box.width, total));
    }

    function onpointerleave(): void {
        if (!scrubbing) return;
        scrubbing = false;
        if (resume > 0) void show(resume);
        else {
            token++;
            frame = null;
        }
    }
</script>

<div
    class="ep"
    class:compact
    data-testid={compact ? 'assistant-episode-row' : 'assistant-episode-card'}>
    <button
        type="button"
        class="ep-media"
        aria-label={label}
        data-testid="assistant-episode-open"
        onclick={() => onopen?.({ movie })}
        {onpointerenter}
        {onpointermove}
        {onpointerleave}>
        {#if stillFailed}
            <span class="ep-fallback" aria-hidden="true">{episode.seriesTitle.charAt(0)}</span>
        {:else}
            <img
                src={getCatalogThumbUrl(episode.id, { size: 'card' })}
                alt=""
                loading="lazy"
                draggable="false"
                onerror={() => (stillFailed = true)} />
        {/if}
        {#if frame}
            <span
                class="ep-frame"
                data-testid="assistant-episode-frame"
                aria-hidden="true"
                style:background-image={cssUrl(frame.href)}
                style:background-size={frame.backgroundSize}
                style:background-position={frame.backgroundPosition}></span>
        {/if}
        {#if percent > 0 && !compact}
            <span class="ep-progress" aria-hidden="true" data-testid="assistant-episode-progress">
                <span class="ep-progress-fill" style:width="{percent}%"></span>
            </span>
        {/if}
    </button>
    <div class="ep-meta">
        <div class="ep-text">
            <span class="ep-series">{episode.seriesTitle}</span>
            <span class="ep-what">{line}</span>
        </div>
        <button
            type="button"
            class="btn btn-sm variant-filled-primary ep-play"
            data-testid="assistant-episode-play"
            aria-label={playLabel}
            onclick={() => onplay?.({ movie })}>
            {resume > 0 ? m.assistant_continue_plain() : m.assistant_watch_now()}
        </button>
    </div>
</div>

<style>
    .ep {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        width: 100%;
        max-width: 26rem;
    }

    /* The box is 16:9 before anything has loaded, so the card never moves the
       text above it. */
    .ep-media {
        position: relative;
        display: block;
        width: 100%;
        aspect-ratio: 16 / 9;
        overflow: hidden;
        border-radius: 0.5rem;
        background: var(--color-surface-700, #27272a);
        padding: 0;
        border: 0;
        cursor: pointer;
    }

    .ep-media:focus-visible {
        outline: 2px solid var(--color-primary-500, #6366f1);
        outline-offset: 2px;
    }

    .ep-media img,
    .ep-frame {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
    }

    .ep-media img {
        object-fit: cover;
    }

    .ep-frame {
        background-repeat: no-repeat;
    }

    .ep-fallback {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 2rem;
        font-weight: 700;
        color: white;
    }

    .ep-progress {
        position: absolute;
        inset: auto 0 0 0;
        height: 0.25rem;
        background: rgb(0 0 0 / 0.55);
    }

    .ep-progress-fill {
        display: block;
        height: 100%;
        background: var(--color-primary-500, #6366f1);
    }

    .ep-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        min-height: 2.25rem;
    }

    .ep-text {
        display: flex;
        flex-direction: column;
        min-width: 0;
        font-size: 0.8125rem;
        line-height: 1.25;
    }

    .ep-series {
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .ep-what {
        color: var(--color-surface-300, #d4d4d8);
    }

    .ep-play {
        flex: none;
    }

    /* Several episodes: a row with a small still. */
    .ep.compact {
        flex-direction: row;
        align-items: center;
        max-width: none;
        gap: 0.75rem;
    }

    .ep.compact .ep-media {
        flex: none;
        width: 6.5rem;
    }

    .ep.compact .ep-meta {
        flex: 1;
        min-width: 0;
    }

    @media (hover: hover) and (pointer: fine) {
        .ep:not(.compact) .ep-media {
            cursor: col-resize;
        }
    }
</style>

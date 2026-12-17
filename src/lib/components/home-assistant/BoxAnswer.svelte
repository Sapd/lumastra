<!--
SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
SPDX-License-Identifier: AGPL-3.0-only
-->
<!--
@component
An answer in the homepage box: plain prose, no bubble. The same component shows
the answer while it streams and when it is done, so nothing jumps when it
finishes. Titles become links the moment their reference is complete; only the
paragraph that is still growing is re-rendered, so links above stay clickable.
-->
<script lang="ts">
    import { Icon, ClipboardDocument, CheckCircle } from 'svelte-hero-icons';
    import { resolveMovieByRef } from '$lib/utils/assistant-utils';
    import type { RecommendedMovie } from '$lib/types/assistant';
    import * as m from '$lib/paraglide/messages';
    import { renderAnswerParagraphs } from './box-answer';

    interface Props {
        content: string;
        /** The titles shown with this answer: a reference resolves against them. */
        movies?: readonly RecommendedMovie[];
        streaming?: boolean;
        onmovieclick?: (detail: { movie: RecommendedMovie }) => void;
    }
    let { content, movies = [], streaming = false, onmovieclick }: Props = $props();

    const paragraphs = $derived(renderAnswerParagraphs(content, movies, streaming));

    let copied = $state(false);
    let copiedTimer: ReturnType<typeof setTimeout> | undefined;
    let root = $state<HTMLElement>();

    function handleClick(event: MouseEvent): void {
        const link = (event.target as HTMLElement).closest<HTMLAnchorElement>(
            'a[data-internal-link="modal"]',
        );
        if (!link) return;
        event.preventDefault();
        const ref = link.dataset.ref;
        const movie = ref
            ? resolveMovieByRef([...movies], ref)
            : movies[Number(link.dataset.movieIndex)];
        if (movie) onmovieclick?.({ movie });
    }

    async function copyAnswer(): Promise<void> {
        const text = root?.querySelector('.answer-text')?.textContent ?? content;
        try {
            await navigator.clipboard.writeText(text.trim());
            copied = true;
            clearTimeout(copiedTimer);
            copiedTimer = setTimeout(() => (copied = false), 2000);
        } catch {
            // Clipboard refused (permissions): nothing to show.
        }
    }
</script>

<div
    class="box-answer"
    bind:this={root}
    aria-busy={streaming ? true : undefined}
    data-testid="box-answer">
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="answer-text" onclick={handleClick}>
        {#each paragraphs as html, index (index)}
            <p>
                <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by renderAnswerParagraphs -->
                {@html html}{#if streaming && index === paragraphs.length - 1}<span
                        class="caret"
                        aria-hidden="true"></span
                    >{/if}
            </p>
        {/each}
    </div>
    {#if !streaming && content.trim()}
        <div class="answer-tools">
            <button
                type="button"
                class="answer-tool"
                onclick={copyAnswer}
                aria-label={copied ? m.assistant_copied() : m.assistant_copy()}
                title={copied ? m.assistant_copied() : m.assistant_copy()}>
                <Icon
                    src={copied ? CheckCircle : ClipboardDocument}
                    class="w-4 h-4"
                    aria-hidden="true" />
            </button>
        </div>
    {/if}
</div>

<style>
    .box-answer {
        position: relative;
        max-width: 68ch;
    }

    .answer-text {
        color: var(--color-surface-100);
        font-size: 0.9375rem;
        line-height: 1.65;
        overflow-wrap: anywhere;
    }

    .answer-text p {
        margin: 0;
    }

    .answer-text p + p {
        margin-top: 0.7em;
    }

    .answer-text :global(strong) {
        font-weight: 600;
        color: var(--color-surface-50);
    }

    /* Titles: same weight and size as the text around them, so a title turning
       into a link mid-stream never moves a word. Colour and a quiet underline
       mark it; hover makes the underline solid. */
    .answer-text :global(a) {
        color: var(--color-primary-200);
        text-decoration-line: underline;
        text-decoration-thickness: 1px;
        text-underline-offset: 0.22em;
        text-decoration-color: color-mix(in oklab, var(--color-primary-400) 45%, transparent);
        border-radius: 0.2rem;
        transition:
            color 0.15s,
            text-decoration-color 0.15s;
    }

    .answer-text :global(a:hover) {
        color: var(--color-surface-50);
        text-decoration-color: var(--color-primary-300);
    }

    .answer-text :global(a:focus-visible) {
        outline: 2px solid var(--color-primary-400);
        outline-offset: 2px;
    }

    /* The streaming position: a thin bar after the last word. */
    .caret {
        display: inline-block;
        width: 2px;
        height: 1em;
        margin-left: 2px;
        vertical-align: -0.12em;
        background: var(--color-primary-300);
        border-radius: 1px;
        animation: box-answer-caret 1s steps(2, start) infinite;
    }

    @keyframes box-answer-caret {
        to {
            visibility: hidden;
        }
    }

    .answer-tools {
        display: flex;
        gap: 0.25rem;
        margin-top: 0.35rem;
        opacity: 0;
        transition: opacity 0.15s;
    }

    .box-answer:hover .answer-tools,
    .box-answer:focus-within .answer-tools {
        opacity: 1;
    }

    @media (hover: none) {
        .answer-tools {
            opacity: 1;
        }
    }

    .answer-tool {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 1.75rem;
        height: 1.75rem;
        border-radius: 0.5rem;
        color: var(--color-surface-300);
    }

    /* A fingertip needs 44px; the icon stays small. */
    @media (pointer: coarse) {
        .answer-tool {
            width: 2.75rem;
            height: 2.75rem;
        }
    }

    .answer-tool:hover {
        color: var(--color-surface-100);
        background: var(--color-surface-700);
    }

    .answer-tool:focus-visible {
        outline: 2px solid var(--color-primary-400);
        outline-offset: 1px;
    }

    @media (prefers-reduced-motion: reduce) {
        .caret {
            animation: none;
        }
    }

    /* One step larger on the largest screens; the line stays at 68ch. */
    @media (min-width: 1920px) {
        .answer-text {
            font-size: 1.0625rem;
        }
    }
</style>

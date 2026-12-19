<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The conversation in the panel: the turns so far, the answer on its way
  (steps or streaming text first, cards under it), the error line and the
  spacer that lets the latest question sit at the top. It renders into the
  panel's scroll column without a wrapper of its own. The state is the
  AssistantChat's; this only shows it.
-->
<script lang="ts">
    import * as m from '$lib/paraglide/messages.js';
    import type { RecommendedMovie } from '$lib/types/assistant';
    import type { AssistantDialogId } from '$lib/schemas/assistant-ui.js';
    import AssistantUiBlocks from '$lib/components/ai-assistant/AssistantUiBlocks.svelte';
    import BoxAnswer from './BoxAnswer.svelte';
    import { answerMovies, finishedLabel, type AssistantChat } from './assistant-chat.svelte.js';
    import type { HomeChip } from '$lib/schemas/assistant-ui.js';
    import { chipLabel } from '$lib/components/ai-assistant/assistant-ui-text.js';
    import { dragScroll } from '$lib/actions/drag-scroll';
    import { threadChips } from './thread-chips';

    interface Props {
        chat: AssistantChat;
        hasRequestPermission: boolean;
        spacerHeight: number;
        spacerEl?: HTMLElement;
        onfollowup: (text: string) => void;
        onplay: (detail: { movie: RecommendedMovie }) => void;
        onrequest: (detail: { movie: RecommendedMovie }) => void;
        onmovieclick: (detail: { movie: RecommendedMovie }) => void;
        /** A page or dialog button of the answer was clicked: the box gets out of the way. */
        onopendialog?: (dialog: AssistantDialogId) => void;
        onnavigate?: (href: string) => void;
        onstop: () => void;
        onretry: () => void;
        /** The homepage's suggestion chips, offered again under the latest answer. */
        chips?: readonly HomeChip[];
        onchip?: (chip: HomeChip) => void;
    }
    let {
        chat,
        hasRequestPermission,
        spacerHeight,
        spacerEl = $bindable(),
        onfollowup,
        onplay,
        onrequest,
        onmovieclick,
        onopendialog,
        onnavigate,
        onstop,
        onretry,
        chips = [],
        onchip,
    }: Props = $props();

    const lastAssistantIndex = $derived(
        chat.messages.findLastIndex((msg) => msg.role === 'assistant'),
    );

    // Under the latest answer once it has settled: the homepage chips, minus
    // what this conversation asked and what the answer's follow-ups offer.
    const moreChips = $derived.by(() => {
        const last = chat.messages.at(-1);
        if (!onchip || chat.waiting || chat.errorText || last?.role !== 'assistant') return [];
        const asked = chat.messages.filter((msg) => msg.role === 'user').map((msg) => msg.content);
        const followups = (last.uiBlocks ?? []).flatMap((block) =>
            block.type === 'followups' ? block.chips : [],
        );
        // Answer-specific follow-ups replace the opening chips: no second row of suggestions.
        if (followups.length > 0) return [];
        return threadChips(chips, chipLabel, asked, followups);
    });
</script>

{#each chat.messages as message, messageIndex (messageIndex)}
    {#if message.role === 'user'}
        <p class="box-question" class:panel-enter={!message.restored}>
            {message.content}
        </p>
    {:else}
        <div class:panel-enter={!message.streamed && !message.restored}>
            <BoxAnswer
                content={message.content}
                movies={answerMovies(message.recommendedMovies, message.uiBlocks)}
                {onmovieclick} />
        </div>
        {#if message.uiBlocks?.length}
            <div class="panel-blocks" class:panel-enter={!message.blocksShownLive}>
                <AssistantUiBlocks
                    blocks={message.uiBlocks}
                    cardVariant="tile"
                    {hasRequestPermission}
                    interactive={!chat.waiting && messageIndex === lastAssistantIndex}
                    {onfollowup}
                    {onplay}
                    {onrequest}
                    {onmovieclick}
                    {onopendialog}
                    {onnavigate} />
            </div>
        {/if}
    {/if}
{/each}

{#if chat.waiting}
    <!-- The answer takes the place it will keep: text (or the search
         steps) first, cards under it, so arriving cards never move
         the line being read. Only the steps / thinking line is a
         live region; the streaming text is busy, and "answer
         ready" is announced once when it settles. -->
    <div class="panel-waiting" data-testid="home-assistant-waiting">
        {#if chat.streamingText}
            <div data-streaming-answer>
                <BoxAnswer
                    content={chat.streamingText}
                    movies={answerMovies(undefined, chat.liveBlocks)}
                    streaming
                    {onmovieclick} />
            </div>
        {:else}
            <div class="panel-status" role="status" data-testid="home-assistant-status">
                {#if chat.doneSteps.length > 0}
                    <ul class="panel-steps" data-testid="home-assistant-steps">
                        {#each chat.doneSteps as step (step)}
                            <li class="panel-step">
                                {finishedLabel(step)}
                                <span aria-hidden="true">✓</span>
                            </li>
                        {/each}
                    </ul>
                {/if}
                <p class="text-surface-300 flex items-center gap-2">
                    <span class="thinking-dot" aria-hidden="true"></span>
                    <span class="status-current" data-testid="home-assistant-step">
                        {chat.statusLine || m.assistant_status_thinking()}
                    </span>
                </p>
            </div>
        {/if}
    </div>
    {#if chat.stalled}
        <p class="panel-stalled" data-testid="home-assistant-stalled">
            <span>{m.home_assistant_stalled()}</span>
            <button
                type="button"
                class="btn btn-sm variant-ghost-surface"
                data-testid="home-assistant-stop"
                onclick={onstop}>
                {m.home_assistant_stop()}
            </button>
        </p>
    {/if}
    {#if chat.liveBlocks.length > 0}
        <div class="panel-blocks panel-enter" data-testid="home-assistant-live-blocks">
            <AssistantUiBlocks
                blocks={chat.liveBlocks}
                cardVariant="tile"
                {hasRequestPermission}
                interactive={false}
                {onplay}
                {onrequest}
                {onmovieclick}
                {onopendialog}
                {onnavigate} />
        </div>
    {/if}
{/if}

{#if moreChips.length > 0}
    <div
        class="thread-chips"
        role="group"
        aria-label={m.home_assistant_suggestions()}
        data-testid="home-assistant-thread-chips"
        use:dragScroll>
        {#each moreChips as item (item.label)}
            <button type="button" class="thread-chip" onclick={() => onchip?.(item.chip)}>
                {item.label}
            </button>
        {/each}
    </div>
{/if}

{#if chat.errorText}
    <p class="text-warning-400 text-sm flex flex-wrap items-center gap-3" role="alert">
        <span>{chat.errorText}</span>
        {#if chat.lastFailed}
            <button
                type="button"
                class="btn btn-sm variant-ghost-surface"
                data-testid="home-assistant-retry"
                onclick={onretry}>
                {m.home_assistant_retry()}
            </button>
        {/if}
    </p>
{/if}
{#if chat.messages.length > 0 || chat.waiting}
    <div
        class="turn-spacer"
        bind:this={spacerEl}
        style:height="{spacerHeight}px"
        aria-hidden="true">
    </div>
{/if}

<style>
    /* The homepage chips under an answer: one row, quieter than the
       answer's own follow-ups, draggable like the slot's row. */
    .thread-chips {
        display: flex;
        flex-wrap: nowrap;
        gap: 0.5rem;
        margin-top: 0.25rem;
        overflow-x: auto;
        overflow-y: hidden;
        scrollbar-width: none;
        animation: thread-chips-in 240ms ease-out both;
    }

    .thread-chips::-webkit-scrollbar {
        display: none;
    }

    .thread-chips:global([data-overflow-end]) {
        mask-image: linear-gradient(to right, #000 calc(100% - 3rem), transparent);
    }

    .thread-chips:global([data-overflow-start]) {
        mask-image: linear-gradient(to right, transparent, #000 3rem);
    }

    .thread-chips:global([data-overflow-start][data-overflow-end]) {
        mask-image: linear-gradient(
            to right,
            transparent,
            #000 3rem,
            #000 calc(100% - 3rem),
            transparent
        );
    }

    .thread-chips:global([data-dragging]) {
        cursor: grabbing;
        user-select: none;
    }

    .thread-chip {
        flex: none;
        height: 2rem;
        padding: 0 0.75rem;
        border-radius: 9999px;
        border: 1px dashed var(--color-surface-600);
        background: transparent;
        color: var(--color-surface-300);
        font-size: 0.8125rem;
        white-space: nowrap;
    }

    .thread-chip:hover {
        color: var(--color-surface-50);
        border-style: solid;
    }

    .thread-chip:focus-visible {
        outline: 2px solid var(--color-primary-400);
        outline-offset: 2px;
    }

    @media (pointer: coarse) {
        .thread-chip {
            height: 2.75rem;
        }
    }

    @keyframes thread-chips-in {
        from {
            opacity: 0;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .thread-chips {
            animation: none;
        }
    }

    /* The question of a turn: a compact pill on the right. */
    .box-question {
        align-self: flex-end;
        max-width: min(80%, 36rem);
        margin: 0.5rem 0 0.125rem;
        padding: 0.5rem 0.875rem;
        border-radius: 1.125rem 1.125rem 0.375rem 1.125rem;
        background: var(--color-surface-700);
        color: var(--color-surface-50);
        font-size: 0.9375rem;
        line-height: 1.45;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
    }

    .box-question:first-child {
        margin-top: 0;
    }

    .turn-spacer {
        flex: none;
    }

    .panel-blocks {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        min-width: 0;
    }

    .panel-waiting {
        min-height: 1.5rem;
    }

    .panel-stalled {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
        font-size: 0.875rem;
        color: var(--color-surface-300);
    }

    .panel-status {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
    }

    .panel-steps {
        display: flex;
        flex-wrap: wrap;
        gap: 0.25rem 0.5rem;
        list-style: none;
        margin: 0;
        padding: 0;
    }

    .panel-step {
        font-size: 0.75rem;
        padding: 0.125rem 0.5rem;
        border-radius: 9999px;
        border: 1px solid var(--color-surface-700);
        color: var(--color-surface-300);
    }

    .panel-step span {
        color: var(--color-success-400, var(--color-primary-400));
    }

    /* A light sweeps over the current step. A moving overlay, not an animated
       gradient, so only transform changes. */
    .status-current {
        position: relative;
        overflow: hidden;
    }

    .status-current::after {
        content: '';
        position: absolute;
        inset: 0;
        background: linear-gradient(90deg, transparent, rgb(255 255 255 / 0.22), transparent);
        transform: translateX(-100%);
        animation: home-assistant-shimmer 1.6s ease-in-out infinite;
    }

    @keyframes home-assistant-shimmer {
        to {
            transform: translateX(100%);
        }
    }

    /* New blocks fade up; streaming text never does. */
    .panel-enter {
        animation: home-assistant-enter 180ms cubic-bezier(0.2, 0, 0, 1) both;
    }

    @keyframes home-assistant-enter {
        from {
            opacity: 0;
            transform: translateY(6px);
        }
    }

    @keyframes home-assistant-fade {
        from {
            opacity: 0;
        }
    }

    .thinking-dot {
        width: 0.5rem;
        height: 0.5rem;
        border-radius: 9999px;
        background: var(--color-primary-400);
        animation: home-assistant-pulse 1.2s ease-in-out infinite;
    }

    @keyframes home-assistant-pulse {
        0%,
        100% {
            opacity: 0.3;
        }
        50% {
            opacity: 1;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .thinking-dot,
        .status-current::after {
            animation: none;
        }

        .panel-enter {
            animation: home-assistant-fade 120ms linear both;
        }
    }
</style>

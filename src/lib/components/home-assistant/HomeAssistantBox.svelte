<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The assistant box under the homepage hero.

  Two parts, and the split is the point:

  - The SLOT sits in the page flow and has a fixed height (one input row, one
    chip row that scrolls sideways and never wraps). It looks the same whether
    the panel is open or not, so nothing below it ever moves.
  - The PANEL is a fixed layer on top of the page, moved to <body>, anchored
    to the slot's top edge and growing downward to about 70 % of the viewport
    (a full-height sheet on a phone). The page beneath keeps its scroll
    position.

  A conversation here is short-lived on purpose: opening the box from
  collapsed starts a new one and sends no earlier turns to the model, and a
  follow-up sends at most the last six. An old conversation would be paid for
  again with every round of every question. Nothing stored is deleted: "Open
  full chat" shows everything.

  Waiting: the model first thinks for a second or three and then the whole
  answer arrives in one burst, so there is an explicit "Thinking…" line from
  send until the first event, and no typewriter effect.
-->
<script lang="ts">
    import { tick } from 'svelte';
    import { page } from '$app/stores';
    import { Icon, Sparkles, PaperAirplane, XMark } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages.js';
    import { resolve } from '$lib/paths';
    import * as aiApi from '$lib/api/ai';
    import type {
        AssistantUiBlock,
        HomeAssistantData,
        HomeChip,
    } from '$lib/schemas/assistant-ui.js';
    import type { Message, RecommendedMovie } from '$lib/types/assistant';
    import { navigateToWatch } from '$lib/stores/watch-navigation';
    import { buildMediaKey } from '$lib/utils/media-id-helpers';
    import { openMediaModal, handleRequestAction } from '$lib/utils/modal-utils';
    import { resolveRequestUrl } from '$lib/utils/request-url';
    import { trapFocus } from '$lib/utils/focus-trap';
    import { Z } from '$lib/utils/z-index';
    import AssistantMessage from '$lib/components/ai-assistant/AssistantMessage.svelte';
    import AssistantUiBlocks from '$lib/components/ai-assistant/AssistantUiBlocks.svelte';
    import {
        chipLabel,
        isSafeAssistantHref,
        toolStatusLabel,
    } from '$lib/components/ai-assistant/assistant-ui-text.js';

    interface Props {
        data: HomeAssistantData;
    }
    let { data }: Props = $props();

    /** Follow-ups send at most this many earlier turns (three exchanges). */
    const HISTORY_TURNS = 6;
    const MAX_MESSAGE_LENGTH = 5000;
    const PANEL_ID = 'home-assistant-panel';
    const SLOT_INPUT_ID = 'home-assistant-input';

    type BoxMessage = Message & { uiBlocks?: AssistantUiBlock[] };

    let open = $state(false);
    let draft = $state('');
    let messages = $state<BoxMessage[]>([]);
    let waiting = $state(false);
    /** '' while thinking; a tool line while a tool runs. */
    let statusLine = $state('');
    let streamingText = $state('');
    let liveBlocks = $state<AssistantUiBlock[]>([]);
    let errorText = $state('');
    let panelStyle = $state('');

    let slotEl = $state<HTMLElement | null>(null);
    let slotInputEl = $state<HTMLTextAreaElement | null>(null);
    let panelInputEl = $state<HTMLTextAreaElement | null>(null);
    let scrollEl = $state<HTMLElement | null>(null);
    let abortController: AbortController | null = null;

    const chatbotName = $derived(data.chatbotName);
    const hasRequestPermission = $derived($page.data?.user?.hasRequestPermission !== false);
    const requestsEnabled = $derived($page.data?.features?.requests === true);
    const lastAssistantIndex = $derived(messages.findLastIndex((msg) => msg.role === 'assistant'));

    function portal(node: HTMLElement): { destroy: () => void } {
        document.body.appendChild(node);
        return { destroy: () => node.remove() };
    }

    /** Anchor the panel to the slot's top edge, keeping it inside the viewport. */
    function placePanel(): void {
        if (!slotEl) return;
        const rect = slotEl.getBoundingClientRect();
        const viewportHeight = window.innerHeight;
        if (window.innerWidth < 640) {
            // A full-height sheet. On a phone the on-screen keyboard shrinks
            // the VISUAL viewport, not the layout viewport: sized by `100vh`
            // or `inset: 0` the input row would sit under the keyboard. Follow
            // the visual viewport where there is one; `100dvh` otherwise.
            const viewport = window.visualViewport;
            panelStyle = viewport
                ? `top: ${Math.round(viewport.offsetTop)}px; left: 0; width: 100%; height: ${Math.round(viewport.height)}px; border-radius: 0;`
                : 'top: 0; left: 0; width: 100%; height: 100dvh; border-radius: 0;';
            return;
        }
        const height = Math.min(Math.round(viewportHeight * 0.7), viewportHeight - 32);
        const top = Math.max(16, Math.min(rect.top, viewportHeight - 16 - height));
        panelStyle = `top: ${Math.round(top)}px; left: ${Math.round(rect.left)}px; width: ${Math.round(rect.width)}px; height: ${height}px;`;
    }

    async function openPanel(): Promise<void> {
        if (open) return;
        // A new question starts fresh; a reply still on its way is kept.
        if (!waiting) {
            messages = [];
            liveBlocks = [];
            errorText = '';
        }
        placePanel();
        open = true;
        await tick();
        panelInputEl?.focus();
    }

    /**
     * Closing returns focus to the slot's input. Focus alone never opens the
     * panel (see the slot markup), so this cannot reopen it.
     */
    function closePanel(): void {
        if (!open) return;
        open = false;
        void tick().then(() => slotInputEl?.focus());
    }

    function onPanelKeydown(event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            event.stopPropagation();
            closePanel();
        }
    }

    function scrollToEnd(): void {
        void tick().then(() => {
            if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
        });
    }

    function handleBlock(block: AssistantUiBlock): void {
        // Asked for directly ("play X"): the server marks it `auto`, and only
        // a link to the player is ever followed.
        if (
            block.type === 'client_action' &&
            block.action === 'play' &&
            block.auto &&
            isSafeAssistantHref('play', block.href)
        ) {
            closePanel();
            // navigateToWatch remembers this page as the place to return to.
            void navigateToWatch(decodeURIComponent(block.href.slice('/watch/'.length)));
            return;
        }
        liveBlocks = [...liveBlocks, block];
        scrollToEnd();
    }

    /**
     * @param origin `typed` for what the user wrote in the input; `chip` for a
     *   suggestion or follow-up button. A chip's text may have been written by
     *   a model, so the server lets a chip turn change nothing without a
     *   confirmation card.
     */
    async function send(text: string, origin: aiApi.AssistantTurnOrigin): Promise<void> {
        const question = text.trim();
        if (!question || waiting || question.length > MAX_MESSAGE_LENGTH) return;
        await openPanel();

        const history = aiApi.assistantHistoryToSend(messages, HISTORY_TURNS);
        messages = [...messages, { role: 'user', content: question, timestamp: new Date() }];
        draft = '';
        errorText = '';
        waiting = true;
        statusLine = '';
        streamingText = '';
        liveBlocks = [];
        scrollToEnd();

        abortController = new AbortController();
        let finished = false;
        try {
            await aiApi.sendAssistantMessageStream(
                { message: question, history, ui: true, origin, surface: 'home' },
                {
                    onStatus: (status) => {
                        if (status.phase === 'tool') {
                            statusLine = toolStatusLabel(status.tool ?? '');
                        } else {
                            // A new model round: earlier text was a preamble.
                            statusLine = '';
                            streamingText = '';
                        }
                    },
                    onText: (delta) => {
                        statusLine = '';
                        streamingText += delta;
                        scrollToEnd();
                    },
                    onUi: handleBlock,
                    onDone: (done) => {
                        finished = true;
                        // Blocks were rendered as they arrived; a non-streaming
                        // answer delivers them here instead.
                        const blocks = liveBlocks.length > 0 ? liveBlocks : (done.uiBlocks ?? []);
                        if (liveBlocks.length === 0) {
                            for (const block of done.uiBlocks ?? []) handleBlock(block);
                        }
                        const hasCards = blocks.some((block) => block.type === 'cards');
                        const movies = done.recommendedMovies ?? [];
                        messages = [
                            ...messages,
                            {
                                role: 'assistant',
                                content: done.response,
                                timestamp: new Date(),
                                recommendedMovies: movies,
                                uiBlocks:
                                    hasCards || movies.length === 0
                                        ? blocks
                                        : [
                                              {
                                                  type: 'cards',
                                                  layout: 'carousel',
                                                  items: movies,
                                              },
                                              ...blocks,
                                          ],
                            },
                        ];
                    },
                    onError: (err) => {
                        finished = true;
                        errorText =
                            err.status === 429
                                ? m.home_assistant_error_too_fast()
                                : m.home_assistant_error();
                    },
                },
                abortController.signal,
            );
            if (!finished) errorText = m.home_assistant_error();
        } catch (err) {
            const aborted = err instanceof Error && err.name === 'AbortError';
            if (!aborted) errorText = m.home_assistant_error();
        } finally {
            waiting = false;
            statusLine = '';
            streamingText = '';
            liveBlocks = [];
            abortController = null;
            scrollToEnd();
        }
    }

    /**
     * A chip the server already answered: show its text as the user's message
     * and its answer with the card as the reply. No request is made, so there
     * is nothing to wait for; the turns count as history for a follow-up.
     */
    async function showResolved(chip: Extract<HomeChip, { kind: 'resolved' }>): Promise<void> {
        if (waiting) return;
        await openPanel();
        const now = new Date();
        messages = [
            ...messages,
            { role: 'user', content: chip.text, timestamp: now },
            { role: 'assistant', content: chip.answer, timestamp: now, uiBlocks: chip.ui },
        ];
        errorText = '';
        scrollToEnd();
    }

    /** A click on a chip: answered ones show at once, the others start a question. */
    function chooseChip(chip: HomeChip): void {
        if (chip.kind === 'resolved') void showResolved(chip);
        else void send(chipLabel(chip), 'chip');
    }

    function onInputKeydown(event: KeyboardEvent): void {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            void send(draft, 'typed');
        }
    }

    /**
     * The collapsed input opens the panel on a click, on typing and on Enter.
     * NOT on focus: tabbing through the page must not throw a modal dialog at
     * a keyboard or screen-reader user who is only passing by.
     */
    function onSlotKeydown(event: KeyboardEvent): void {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        if (draft.trim()) void send(draft, 'typed');
        else void openPanel();
    }

    function handlePlay(detail: { movie: RecommendedMovie }): void {
        const id = detail.movie.externalIds?.internal;
        if (!id) return;
        closePanel();
        // An episode card plays THAT episode: its link is the player for the
        // episode id, while the card's ids are those of the series.
        const href = detail.movie.actionUrl;
        if (href && isSafeAssistantHref('play', href)) {
            const target = decodeURIComponent(href.slice('/watch/'.length));
            if (target !== id) {
                void navigateToWatch(target);
                return;
            }
        }
        void navigateToWatch(buildMediaKey(detail.movie.externalIds, detail.movie.mediaType) ?? id);
    }

    function handleRequest(detail: { movie: RecommendedMovie }): void {
        const movie = detail.movie;
        handleRequestAction(
            {
                externalIds: movie.externalIds,
                mediaType: movie.mediaType,
                title: movie.title,
                posterPath: '',
                year: movie.releaseDate?.substring(0, 4) || '',
            },
            requestsEnabled,
            resolveRequestUrl($page.data),
            hasRequestPermission,
        );
    }

    function handleMovieClick(detail: { movie: RecommendedMovie }): void {
        const movie = detail.movie;
        openMediaModal(
            {
                externalIds: movie.externalIds,
                mediaType: movie.mediaType,
                title: movie.title,
                overview: movie.overview || '',
                rating: movie.imdbRating || 0,
                isAvailable: movie.isAvailable,
                genres: movie.genres || [],
                criticRating: movie.rtRating,
            },
            '',
        );
    }

    $effect(() => {
        if (!open) return;
        const onResize = (): void => placePanel();
        const viewport = window.visualViewport;
        window.addEventListener('resize', onResize);
        // The keyboard opening or closing resizes and scrolls the visual viewport.
        viewport?.addEventListener('resize', onResize);
        viewport?.addEventListener('scroll', onResize);
        return () => {
            window.removeEventListener('resize', onResize);
            viewport?.removeEventListener('resize', onResize);
            viewport?.removeEventListener('scroll', onResize);
        };
    });

    $effect(() => () => abortController?.abort());
</script>

<!-- The slot: in the page flow, fixed height, identical open or closed. -->
<div class="home-assistant-slot" bind:this={slotEl} data-testid="home-assistant-slot">
    <label class="sr-only" for={SLOT_INPUT_ID}>
        {m.home_assistant_label({ name: chatbotName })}
    </label>
    <div class="slot-input-row">
        <Icon src={Sparkles} class="w-5 h-5 text-primary-400 shrink-0" aria-hidden="true" />
        <textarea
            id={SLOT_INPUT_ID}
            bind:this={slotInputEl}
            bind:value={draft}
            rows="1"
            maxlength={MAX_MESSAGE_LENGTH}
            placeholder={m.home_assistant_placeholder()}
            aria-haspopup="dialog"
            aria-controls={PANEL_ID}
            class="slot-input"
            onclick={() => void openPanel()}
            oninput={() => void openPanel()}
            onkeydown={onSlotKeydown}></textarea>
        <button
            type="button"
            class="slot-send"
            aria-label={m.home_assistant_send()}
            aria-expanded={open}
            aria-controls={PANEL_ID}
            onclick={() => (draft.trim() ? void send(draft, 'typed') : void openPanel())}>
            <Icon src={PaperAirplane} class="w-5 h-5" aria-hidden="true" />
        </button>
    </div>
    <div class="slot-chips" role="group" aria-label={m.home_assistant_suggestions()}>
        {#each data.chips as chip, chipIndex (chipIndex)}
            <button
                type="button"
                class="slot-chip"
                aria-haspopup="dialog"
                onclick={() => chooseChip(chip)}>
                {chipLabel(chip)}
            </button>
        {/each}
    </div>
</div>

{#if open}
    <div
        use:portal
        class="home-assistant-layer"
        style="z-index: {Z.NAV_POPUP}"
        data-testid="home-assistant-layer">
        <button
            type="button"
            class="home-assistant-backdrop"
            aria-label={m.home_assistant_close()}
            tabindex="-1"
            onclick={closePanel}></button>
        <div
            id={PANEL_ID}
            class="home-assistant-panel"
            style={panelStyle}
            role="dialog"
            aria-modal="true"
            aria-label={m.home_assistant_panel_label({ name: chatbotName })}
            tabindex="-1"
            use:trapFocus
            onkeydown={onPanelKeydown}
            data-testid="home-assistant-panel">
            <header class="panel-header">
                <span class="flex items-center gap-2 font-semibold min-w-0">
                    <Icon
                        src={Sparkles}
                        class="w-5 h-5 text-primary-400 shrink-0"
                        aria-hidden="true" />
                    <span class="truncate">{chatbotName}</span>
                </span>
                <span class="flex items-center gap-2 shrink-0">
                    <a class="btn btn-sm variant-ghost-surface" href={resolve('/assistant')}>
                        {m.home_assistant_open_full()}
                    </a>
                    <button
                        type="button"
                        class="btn btn-sm variant-ghost-surface p-1"
                        aria-label={m.home_assistant_close()}
                        onclick={closePanel}>
                        <Icon src={XMark} class="w-5 h-5" aria-hidden="true" />
                    </button>
                </span>
            </header>

            <div class="panel-scroll" bind:this={scrollEl}>
                {#if messages.length === 0 && !waiting}
                    <p class="text-surface-400 text-sm">{m.home_assistant_empty()}</p>
                    <!-- The slot's chips sit under the panel, so the empty panel repeats them. -->
                    {#if data.chips.length > 0}
                        <div
                            class="panel-chips"
                            role="group"
                            aria-label={m.home_assistant_suggestions()}
                            data-testid="home-assistant-panel-chips">
                            {#each data.chips as chip, chipIndex (chipIndex)}
                                <button
                                    type="button"
                                    class="slot-chip"
                                    onclick={() => chooseChip(chip)}>
                                    {chipLabel(chip)}
                                </button>
                            {/each}
                        </div>
                    {/if}
                {/if}

                {#each messages as message, messageIndex (messageIndex)}
                    <AssistantMessage
                        {message}
                        username={$page.data?.user?.username}
                        {chatbotName}
                        onmovieClick={handleMovieClick} />
                    {#if message.uiBlocks?.length}
                        <div class="panel-blocks">
                            <AssistantUiBlocks
                                blocks={message.uiBlocks}
                                {hasRequestPermission}
                                interactive={!waiting && messageIndex === lastAssistantIndex}
                                onfollowup={(text) => void send(text, 'chip')}
                                onplay={handlePlay}
                                onrequest={handleRequest}
                                onmovieclick={handleMovieClick} />
                        </div>
                    {/if}
                {/each}

                {#if waiting}
                    <!-- Announced once when it settles, not token by token. -->
                    <div class="panel-waiting" role="status" data-testid="home-assistant-waiting">
                        {#if streamingText}
                            <p class="whitespace-pre-wrap break-words">{streamingText}</p>
                        {:else}
                            <p class="text-surface-300 flex items-center gap-2">
                                <span class="thinking-dot" aria-hidden="true"></span>
                                {statusLine || m.assistant_status_thinking()}
                            </p>
                        {/if}
                    </div>
                    {#if liveBlocks.length > 0}
                        <div class="panel-blocks">
                            <AssistantUiBlocks
                                blocks={liveBlocks}
                                {hasRequestPermission}
                                interactive={false}
                                onplay={handlePlay}
                                onrequest={handleRequest}
                                onmovieclick={handleMovieClick} />
                        </div>
                    {/if}
                {/if}

                {#if errorText}
                    <p class="text-warning-400 text-sm" role="alert">{errorText}</p>
                {/if}
            </div>

            <form
                class="panel-input-row"
                onsubmit={(event) => {
                    event.preventDefault();
                    void send(draft, 'typed');
                }}>
                <textarea
                    bind:this={panelInputEl}
                    bind:value={draft}
                    data-autofocus
                    rows="1"
                    maxlength={MAX_MESSAGE_LENGTH}
                    placeholder={m.home_assistant_placeholder()}
                    aria-label={m.home_assistant_label({ name: chatbotName })}
                    class="slot-input"
                    onkeydown={onInputKeydown}></textarea>
                <button
                    type="submit"
                    class="slot-send"
                    aria-label={m.home_assistant_send()}
                    disabled={waiting || !draft.trim()}>
                    <Icon src={PaperAirplane} class="w-5 h-5" aria-hidden="true" />
                </button>
            </form>
        </div>
    </div>
{/if}

<style>
    /* Fixed height: 3rem input row + 0.5rem gap + 2rem chip row + padding.
       It must not depend on its content, or the widgets below would move. */
    .home-assistant-slot {
        height: 6rem;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        overflow: hidden;
    }

    .slot-input-row,
    .panel-input-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        height: 3rem;
        flex: none;
        padding: 0 0.75rem;
        border-radius: 0.75rem;
        border: 1px solid var(--color-surface-600);
        background: rgb(var(--color-surface-800-rgb) / 0.8);
    }

    .slot-input-row:focus-within,
    .panel-input-row:focus-within {
        border-color: var(--color-primary-500);
    }

    .slot-input {
        flex: 1;
        min-width: 0;
        height: 1.5rem;
        line-height: 1.5rem;
        resize: none;
        overflow: hidden;
        background: transparent;
        border: 0;
        outline: none;
        padding: 0;
    }

    .slot-send {
        flex: none;
        display: grid;
        place-items: center;
        width: 2rem;
        height: 2rem;
        border-radius: 9999px;
        color: var(--color-primary-400);
    }

    .slot-send:disabled {
        opacity: 0.4;
        cursor: not-allowed;
    }

    /* One row, scrolls sideways, never wraps. */
    .slot-chips {
        display: flex;
        flex-wrap: nowrap;
        gap: 0.5rem;
        height: 2rem;
        flex: none;
        overflow-x: auto;
        overflow-y: hidden;
        scrollbar-width: none;
    }

    .slot-chips::-webkit-scrollbar {
        display: none;
    }

    .slot-chip {
        flex: none;
        height: 2rem;
        padding: 0 0.75rem;
        border-radius: 9999px;
        border: 1px solid var(--color-surface-600);
        background: rgb(var(--color-surface-800-rgb) / 0.6);
        font-size: 0.875rem;
        white-space: nowrap;
    }

    .slot-chip:hover {
        border-color: var(--color-primary-500);
    }

    /* The panel layer: out of the page flow entirely. */
    .home-assistant-layer {
        position: fixed;
        inset: 0;
    }

    .home-assistant-backdrop {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        background: rgb(0 0 0 / 0.6);
        cursor: default;
    }

    .home-assistant-panel {
        position: fixed;
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding: 0.75rem;
        border-radius: 1rem;
        border: 1px solid var(--color-surface-600);
        background: var(--color-surface-900);
        box-shadow: 0 20px 50px rgb(0 0 0 / 0.5);
        outline: none;
    }

    .panel-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        flex: none;
    }

    .panel-scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
    }

    .panel-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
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
        .thinking-dot {
            animation: none;
        }
    }
</style>

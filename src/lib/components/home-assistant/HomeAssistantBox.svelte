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
  send until the first event, and no typewriter effect. While tools run, the
  line names the current step and the finished ones stay as small checked
  items; a thin light runs along the input row until text arrives.

  Motion (box-motion.ts, CSS below): the panel grows out of the slot's rect
  with `clip-path` (a sheet slide on a phone) and shrinks back on close; the
  DOM stays until that ends. Only clip-path, transform and opacity move, so the
  page never shifts. `prefers-reduced-motion` gets opacity fades only.
-->
<script lang="ts">
    import { tick } from 'svelte';
    import { fade } from 'svelte/transition';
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
    import { BACKDROP_IN_MS, BACKDROP_OUT_MS, REDUCED_MS, panelIn, panelOut } from './box-motion';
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

    /** How often the closed slot's placeholder moves on to the next chip. */
    const PLACEHOLDER_ROTATE_MS = 4000;
    const PLACEHOLDER_FADE_MS = 300;
    /** Chips that stagger in; later ones share the last delay. */
    const MAX_STAGGERED_CHIPS = 6;

    type BoxMessage = Message & {
        uiBlocks?: AssistantUiBlock[];
        /** The cards were already on screen while the answer was coming. */
        blocksShownLive?: boolean;
    };

    let open = $state(false);
    let draft = $state('');
    let messages = $state<BoxMessage[]>([]);
    let waiting = $state(false);
    /** '' while thinking; a tool line while a tool runs. */
    let statusLine = $state('');
    /** Tool steps of this answer that have finished, oldest first. */
    let doneSteps = $state<string[]>([]);
    let reducedMotion = $state(false);
    let placeholderIndex = $state(0);
    let slotHovered = $state(false);
    let slotFocused = $state(false);
    let documentHidden = $state(false);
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
    const rotationTexts = $derived(data.chips.map((chip) => chipLabel(chip)));
    /** The overlay replaces the native placeholder only where it can rotate. */
    const overlayShown = $derived(
        rotationTexts.length >= 2 && !reducedMotion && !open && !slotFocused && draft === '',
    );
    const rotating = $derived(overlayShown && !slotHovered && !documentHidden);
    const placeholderText = $derived(
        rotationTexts.length > 0
            ? m.home_assistant_placeholder_chip({
                  text: rotationTexts[placeholderIndex % rotationTexts.length],
              })
            : '',
    );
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

    /** A finished step reads "Checking your lists ✓": the ellipsis gives way to the tick. */
    function finishedLabel(label: string): string {
        return label.replace(/[….]+$/u, '').trimEnd();
    }

    /** The current step is done: keep it as a checked item. */
    function finishCurrentStep(): void {
        const label = statusLine;
        statusLine = '';
        if (label && !doneSteps.includes(label)) doneSteps = [...doneSteps, label];
    }

    function clearSteps(): void {
        statusLine = '';
        doneSteps = [];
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
     * Closing starts the close transition (the panel stays mounted until it
     * ends); focus returns to the slot's input then, see `onPanelClosed`.
     * Focus alone never opens the panel (see the slot markup), so this cannot
     * reopen it.
     */
    function closePanel(): void {
        if (!open) return;
        open = false;
    }

    /**
     * The panel's own focus trap hands focus back to whatever had it before
     * opening when the panel is removed, which is now after the close
     * transition. Take it back for the slot's input once that has happened.
     */
    function onPanelClosed(event: Event): void {
        // `outroend` bubbles: a chip or status step leaving inside the open
        // panel fires it too, and must not pull focus out of the panel.
        if (event.target !== event.currentTarget || open) return;
        queueMicrotask(() => slotInputEl?.focus());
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
        clearSteps();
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
                            const label = toolStatusLabel(status.tool ?? '');
                            if (label !== statusLine) finishCurrentStep();
                            statusLine = label;
                        } else {
                            // A new model round: earlier text was a preamble.
                            finishCurrentStep();
                            streamingText = '';
                        }
                    },
                    onText: (delta) => {
                        // The answer is coming: the search is over.
                        clearSteps();
                        streamingText += delta;
                        scrollToEnd();
                    },
                    onUi: handleBlock,
                    onDone: (done) => {
                        finished = true;
                        // Blocks were rendered as they arrived; a non-streaming
                        // answer delivers them here instead.
                        const liveShown = liveBlocks.length > 0;
                        const blocks = liveShown ? liveBlocks : (done.uiBlocks ?? []);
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
                                blocksShownLive: liveShown,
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
            clearSteps();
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

    // Reduced motion: no rotating placeholder (and no grow, see box-motion.ts).
    $effect(() => {
        if (typeof window.matchMedia !== 'function') return;
        const query = window.matchMedia('(prefers-reduced-motion: reduce)');
        reducedMotion = query.matches;
        const onChange = (event: MediaQueryListEvent): void => {
            reducedMotion = event.matches;
        };
        query.addEventListener?.('change', onChange);
        return () => query.removeEventListener?.('change', onChange);
    });

    $effect(() => {
        const onVisibility = (): void => {
            documentHidden = document.hidden;
        };
        onVisibility();
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    });

    // Moves on every few seconds while the field is idle, empty and in view.
    $effect(() => {
        if (!rotating) return;
        const timer = setInterval(() => {
            placeholderIndex = (placeholderIndex + 1) % rotationTexts.length;
        }, PLACEHOLDER_ROTATE_MS);
        return () => clearInterval(timer);
    });
</script>

<!-- The slot: in the page flow, fixed height, identical open or closed. -->
<div class="home-assistant-slot" bind:this={slotEl} data-testid="home-assistant-slot">
    <label class="sr-only" for={SLOT_INPUT_ID}>
        {m.home_assistant_label({ name: chatbotName })}
    </label>
    <div class="slot-input-row">
        <Icon src={Sparkles} class="w-5 h-5 text-primary-400 shrink-0" aria-hidden="true" />
        <div class="slot-input-wrap">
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
                class:placeholder-hidden={overlayShown}
                onclick={() => void openPanel()}
                oninput={() => void openPanel()}
                onkeydown={onSlotKeydown}
                onfocus={() => (slotFocused = true)}
                onblur={() => (slotFocused = false)}
                onmouseenter={() => (slotHovered = true)}
                onmouseleave={() => (slotHovered = false)}></textarea>
            {#if overlayShown}
                <!-- A native placeholder cannot cross-fade. The real one stays for screen readers. -->
                {#key placeholderIndex}
                    <span
                        class="slot-placeholder"
                        aria-hidden="true"
                        data-testid="home-assistant-placeholder"
                        in:fade={{ duration: PLACEHOLDER_FADE_MS }}
                        out:fade={{ duration: PLACEHOLDER_FADE_MS }}>
                        {placeholderText}
                    </span>
                {/key}
            {/if}
        </div>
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
            in:fade={{ duration: reducedMotion ? REDUCED_MS : BACKDROP_IN_MS }}
            out:fade={{ duration: reducedMotion ? REDUCED_MS : BACKDROP_OUT_MS }}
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
            in:panelIn={{ slot: slotEl }}
            out:panelOut={{ slot: slotEl }}
            onoutroend={onPanelClosed}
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
                                    style="--stagger: {Math.min(
                                        chipIndex,
                                        MAX_STAGGERED_CHIPS - 1,
                                    )}"
                                    onclick={() => chooseChip(chip)}>
                                    {chipLabel(chip)}
                                </button>
                            {/each}
                        </div>
                    {/if}
                {/if}

                {#each messages as message, messageIndex (messageIndex)}
                    <div class="panel-enter">
                        <AssistantMessage
                            {message}
                            username={$page.data?.user?.username}
                            {chatbotName}
                            onmovieClick={handleMovieClick} />
                    </div>
                    {#if message.uiBlocks?.length}
                        <div class="panel-blocks" class:panel-enter={!message.blocksShownLive}>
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
                    {#if liveBlocks.length > 0}
                        <!-- Cards show as they arrive, above the status row, without waiting for text. -->
                        <div
                            class="panel-blocks panel-enter"
                            data-testid="home-assistant-live-blocks">
                            <AssistantUiBlocks
                                blocks={liveBlocks}
                                {hasRequestPermission}
                                interactive={false}
                                onplay={handlePlay}
                                onrequest={handleRequest}
                                onmovieclick={handleMovieClick} />
                        </div>
                    {/if}
                    <!-- Announced once when it settles, not token by token. -->
                    <div class="panel-waiting" role="status" data-testid="home-assistant-waiting">
                        {#if streamingText}
                            <p class="whitespace-pre-wrap break-words">{streamingText}</p>
                        {:else}
                            <div class="panel-status" data-testid="home-assistant-status">
                                {#if doneSteps.length > 0}
                                    <ul class="panel-steps" data-testid="home-assistant-steps">
                                        {#each doneSteps as step (step)}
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
                                        {statusLine || m.assistant_status_thinking()}
                                    </span>
                                </p>
                            </div>
                        {/if}
                    </div>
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
                {#if waiting && !streamingText}
                    <!-- Runs along the bottom border until the answer text arrives. -->
                    <span
                        class="running-light"
                        aria-hidden="true"
                        data-testid="home-assistant-running-light"></span>
                {/if}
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

    .slot-input-wrap {
        position: relative;
        flex: 1;
        min-width: 0;
    }

    .slot-input-wrap .slot-input {
        width: 100%;
    }

    /* The rotating hint sits over the input; clicks go through to the input. */
    .slot-placeholder {
        position: absolute;
        inset: 0;
        line-height: 1.5rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        pointer-events: none;
        color: var(--color-surface-400);
    }

    .slot-input.placeholder-hidden::placeholder {
        color: transparent;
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

    @supports (backdrop-filter: blur(1px)) {
        .home-assistant-backdrop {
            backdrop-filter: blur(4px);
        }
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
        color: var(--color-surface-400);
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

    /* The thin running light under the input row while waiting. */
    .panel-input-row {
        position: relative;
    }

    .running-light {
        position: absolute;
        left: 0.75rem;
        right: 0.75rem;
        bottom: -1px;
        height: 2px;
        overflow: hidden;
        pointer-events: none;
    }

    .running-light::before {
        content: '';
        position: absolute;
        inset: 0;
        width: 30%;
        background: linear-gradient(90deg, transparent, var(--color-primary-400), transparent);
        transform: translateX(-100%);
        animation: home-assistant-run 1.4s cubic-bezier(0.4, 0, 0.6, 1) infinite;
    }

    @keyframes home-assistant-run {
        to {
            transform: translateX(334%);
        }
    }

    /* Chips and new blocks fade up; streaming text never does. */
    .panel-chips .slot-chip {
        animation: home-assistant-rise 200ms cubic-bezier(0.2, 0, 0, 1) both;
        animation-delay: calc(120ms + var(--stagger, 0) * 30ms);
    }

    .panel-enter {
        animation: home-assistant-enter 180ms cubic-bezier(0.2, 0, 0, 1) both;
    }

    @keyframes home-assistant-rise {
        from {
            opacity: 0;
            transform: translateY(4px);
        }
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
        .status-current::after,
        .running-light::before {
            animation: none;
        }

        .running-light::before {
            width: 100%;
            transform: none;
            opacity: 0.6;
        }

        .panel-chips .slot-chip,
        .panel-enter {
            animation: home-assistant-fade 120ms linear both;
        }
    }
</style>

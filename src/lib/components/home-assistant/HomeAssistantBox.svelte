<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The assistant: a slot under the homepage hero and a modal.

  Two parts, and the split is the point:

  - The SLOT sits in the page flow and has a fixed height (one input row, one
    chip row that scrolls sideways and never wraps). It looks the same whether
    the modal is open or not, so nothing below it ever moves.
  - The MODAL is a fixed layer on top of the page, moved to <body>: centered,
    as wide as the search overlay, about 85 % of the viewport tall (a
    full-screen sheet on a phone), same backdrop. The page beneath keeps its
    scroll position. It is THE assistant: there is no separate chat page.
    `/assistant` redirects to the homepage, which calls `openAssistant`.

  The conversation is kept while the page lives (closing and reopening shows
  it again) and across reloads: the first open restores the last turns from
  the server (text only), minus anything cleared with "New conversation",
  which stores a cutoff time that stays hidden. A follow-up sends at most the
  last six turns to the model: an old conversation would be paid for again
  with every round of every question.

  Waiting: the model first thinks for a second or three and then the whole
  answer arrives in one burst, so there is an explicit "Thinking…" line from
  send until the first event, and no typewriter effect. While tools run, the
  line names the current step and the finished ones stay as small checked
  items; a thin light runs along the input row until text arrives.

  Motion (box-motion.ts, CSS below): opened from the slot the modal grows out
  of the slot's rect with `clip-path` (a sheet slide on a phone) and shrinks
  back on close; opened from elsewhere it scales and fades in from the center.
  The DOM stays until that ends. Only clip-path, transform and opacity move,
  so the page never shifts. `prefers-reduced-motion` gets opacity fades only.
-->
<script lang="ts">
    import { dragScroll } from '$lib/actions/drag-scroll';
    import { tick, untrack } from 'svelte';
    import { fade } from 'svelte/transition';
    import { page } from '$app/stores';
    import {
        Icon,
        Sparkles,
        PaperAirplane,
        XMark,
        MagnifyingGlass,
        ArrowUturnLeft,
    } from 'svelte-hero-icons';
    import {
        addRecentSearch,
        clearRecentSearches,
        getRecentSearches,
    } from '$lib/utils/search/recent-searches';
    import * as m from '$lib/paraglide/messages.js';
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
    import { registerSearchOverlay } from '$lib/stores/search-overlay.store';
    import BoxAnswer from './BoxAnswer.svelte';
    import { gapDecision, lastMessageAt } from './conversation-gap';
    import AssistantUiBlocks from '$lib/components/ai-assistant/AssistantUiBlocks.svelte';
    import {
        BACKDROP_IN_MS,
        BACKDROP_OUT_MS,
        PHONE_MAX_WIDTH,
        REDUCED_MS,
        panelIn,
        panelOut,
    } from './box-motion';
    import * as contentApi from '$lib/api/content';
    import { searchEpisodeNumbers } from '$lib/api/episode-numbers';
    import type { SearchResultItem } from '$lib/api/content';
    import { searchPrograms, groupProgramAirings } from '$lib/api/livetv-playback';
    import type { GroupedProgramSearchResult } from '$lib/schemas/livetv';
    import { transformSearchItem } from '$lib/utils/search/transformers';
    import { getItemOpenHandler } from '$lib/utils/search/item-open-handlers';
    import BoxSearch from './BoxSearch.svelte';
    import BoxStrip from './BoxStrip.svelte';
    import { getPlayableId } from '$lib/utils/media-id-helpers';
    import {
        FILTER_TYPES,
        FILTERED_RESULT_LIMIT,
        MIN_SEARCH_LENGTH,
        PROGRAM_FILTER_LIMIT,
        PROGRAM_RESULT_LIMIT,
        SEARCH_FETCH_LIMIT,
        QUICK_PAUSE_AFTER_ABORT_MS,
        QUICK_PAUSE_MS,
        QuickAnswerCache,
        QuickPassBudget,
        SEARCH_DEBOUNCE_MS,
        STRIP_RESULT_LIMIT,
        looksLikeLookup,
        SEARCH_RESULT_LIMIT,
        filterFromText,
        groupEpisodes,
        NUMBERED_EPISODE_LIMIT,
        parseSearchText,
        rankNumberedEpisodes,
        withEpisodeNumbers,
        instantQuestions,
        shouldAutoAsk,
        type QuickState,
        type SearchFilter,
    } from './box-search';
    import {
        chipLabel,
        isSafeAssistantHref,
        toolStatusLabel,
    } from '$lib/components/ai-assistant/assistant-ui-text.js';

    interface Props {
        data: HomeAssistantData;
        /** Opens the ⌘F search overlay with this text ("All results"). */
        onopensearch?: (query: string) => void;
    }
    let { data, onopensearch }: Props = $props();

    /** Follow-ups send at most this many earlier turns (three exchanges) unless the server says more. */
    const DEFAULT_HISTORY_TURNS = 6;
    /** Mirrors the server schema's cap on one message (`message` in schemas/ai.ts); longer text would be refused. */
    const MAX_MESSAGE_LENGTH = 5000;
    /** The assistant's "slow down" status, and the ones that switch the quick answer off for the page. */
    const HTTP_TOO_MANY_REQUESTS = 429;
    const QUICK_REFUSAL_STATUSES: ReadonlySet<number> = new Set([HTTP_TOO_MANY_REQUESTS, 403, 503]);
    /** No frame (status, text, card) for this long: offer "Stop". */
    const STALL_MS = 8000;
    const PANEL_ID = 'home-assistant-panel';
    const SLOT_INPUT_ID = 'home-assistant-input';
    const RESULTS_ID = 'home-assistant-results';
    const STRIP_ID = 'home-assistant-strip-results';
    const stripOptionId = (index: number): string => `${STRIP_ID}-${index}`;
    const resultOptionId = (index: number): string => `${RESULTS_ID}-${index}`;

    /** How often the closed slot's placeholder moves on to the next chip. */
    const PLACEHOLDER_ROTATE_MS = 4000;
    const PLACEHOLDER_FADE_MS = 300;
    /** Chips that stagger in; later ones share the last delay. */
    const MAX_STAGGERED_CHIPS = 6;

    /**
     * localStorage key prefix: ISO cutoff, so a conversation cleared with "New
     * conversation" stays cleared across reloads. Per user (see `cutoffKey`):
     * on a shared browser one person's cutoff must not hide another's talk.
     */
    const HISTORY_CUTOFF_KEY = 'assistant:historyCutoff';
    /** The empty state waits this long for the history call before it shows. */
    const HISTORY_WAIT_MS = 600;
    const HISTORY_LIMIT = 50;

    type BoxMessage = Message & {
        /** Restored from the server: no entrance motion, text only. */
        restored?: boolean;
        uiBlocks?: AssistantUiBlock[];
        /** The cards were already on screen while the answer was coming. */
        blocksShownLive?: boolean;
        /** The text was on screen while it streamed: it replaces it without an entrance. */
        streamed?: boolean;
    };

    let open = $state(false);
    let draft = $state('');
    let messages = $state<BoxMessage[]>([]);
    /**
     * A conversation set aside after a quiet gap (see conversation-gap.ts):
     * "Continue earlier conversation" brings it back. Null when there is none
     * or it is older than a day.
     */
    let earlier = $state<BoxMessage[] | null>(null);
    /**
     * Set when a quiet gap started a fresh conversation. The first question
     * then sets the history cutoff, so a reload shows only the new one.
     */
    let freshStart = false;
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
    /** The question to resend when the error line's "Try again" is clicked. */
    let lastFailed = $state<{ text: string } | null>(null);
    let panelStyle = $state('');
    /** The slot the modal grows out of; null when it opened from elsewhere. */
    let motionSlot = $state<HTMLElement | null>(null);
    /** "New conversation" was clicked once and waits for its confirmation. */
    let confirmingNew = $state(false);
    /** False while the history call runs: the empty state must not flash first. */
    let emptyReady = $state(true);
    let confirmButtonEl = $state<HTMLButtonElement | null>(null);
    /** Whatever had focus when the modal opened, so closing can give it back. */
    let openerEl: HTMLElement | null = null;
    /** It opened from the slot (even when the slot was off screen and nothing grew from it). */
    let openedFromSlot = false;
    /** The history is asked for once per page session, on the first open. */
    let historyRequested = false;
    /** The history call in flight (or done): a first question waits for it, bounded. */
    let historyLoad: Promise<void> | null = null;
    /** No frame for STALL_MS: the answer is slow, and the user may stop waiting. */
    let stalled = $state(false);
    /** Read out by a screen reader through one persistent live region. */
    let announcement = $state('');
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    /** Text deltas wait here for the next animation frame (see queueText). */
    let pendingText = '';
    let flushFrame = 0;

    let slotEl = $state<HTMLElement | null>(null);
    let slotInputEl = $state<HTMLTextAreaElement | null>(null);
    let panelInputEl = $state<HTMLTextAreaElement | null>(null);
    let scrollEl = $state<HTMLElement | null>(null);
    let abortController: AbortController | null = null;

    // ── Search while typing (before Enter; spec Part C) ──────────────────────
    /** null until the first search for the current text is back. */
    let searchResults = $state<SearchResultItem[] | null>(null);
    /** The text `searchResults` belong to. */
    let resultsFor = $state('');
    let programResults = $state<GroupedProgramSearchResult[]>([]);
    /** The filter the user clicked; null follows the text (see filterFromText). */
    let chosenFilter = $state<SearchFilter | null>(null);
    let searchLoading = $state(false);
    /** The result the arrow keys picked; -1 is none (Enter asks the assistant). */
    let activeResult = $state(-1);
    let quick = $state<QuickState>({ status: 'idle' });
    /** Off for this page after the assistant said it cannot answer (limit, unavailable). */
    let quickOff = $state(false);
    const quickCache = new QuickAnswerCache();
    const quickBudget = new QuickPassBudget();
    // Plain variables, not state: the quick-pass effect must not rerun on them.
    let quickFor = '';
    let quickTypedAt = 0;
    /** The text a pass already ran for: one try per text, even if it failed. */
    let quickTriedFor = '';
    let quickPauseMs = QUICK_PAUSE_MS;
    let quickController: AbortController | null = null;

    // ── Search during a conversation: a strip of rows above the input ────────
    let stripResults = $state<SearchResultItem[]>([]);
    /** The text `stripResults` belong to. */
    let stripResultsFor = $state('');
    /** The row the arrow keys picked in the strip; -1 is none (Enter sends). */
    let stripActive = $state(-1);
    /** Escape hid the strip for this text; typing on shows it again. */
    let stripHiddenFor = $state('');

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
    const hasLiveTv = $derived(
        $page.data?.features?.liveTV === true && ($page.data?.user?.hasLiveTvPermission ?? false),
    );
    /**
     * The text being searched: what is typed into a NEW question. A follow-up
     * in a conversation is a question about it, not a search.
     */
    const searchText = $derived(open && messages.length === 0 && !waiting ? draft.trim() : '');
    const searching = $derived(searchText.length >= MIN_SEARCH_LENGTH);
    /**
     * The draft during a conversation, when it looks like a title lookup: the
     * strip searches it, the follow-up itself is unchanged.
     */
    const stripText = $derived.by(() => {
        if (!open || messages.length === 0) return '';
        const text = draft.trim();
        return text.length >= MIN_SEARCH_LENGTH && looksLikeLookup(text) ? text : '';
    });
    const stripRows = $derived(
        stripText && stripResultsFor === stripText && stripHiddenFor !== stripText
            ? stripResults
            : [],
    );
    const stripShown = $derived(stripRows.length > 0);
    const activeFilter = $derived<SearchFilter>(
        chosenFilter ?? filterFromText(searchText, hasLiveTv) ?? 'all',
    );
    /**
     * On screen: the last results, kept while the next ones load (no flicker).
     * Under "All" a series is not buried under its own episodes.
     */
    const grouped = $derived(
        searching && searchResults
            ? activeFilter === 'all'
                ? groupEpisodes(searchResults, SEARCH_RESULT_LIMIT)
                : { items: searchResults, hiddenEpisodes: 0 }
            : null,
    );
    const shownResults = $derived(grouped?.items ?? null);
    /** What `resultsFor` reads when the results on screen are those of this text and filter. */
    const resultsKey = $derived(
        activeFilter === 'all' ? searchText : `${activeFilter}:${searchText}`,
    );
    const filters = $derived<SearchFilter[]>([
        'all',
        'series',
        'episode',
        'movie',
        'music',
        ...(hasLiveTv ? (['tv'] as const) : []),
    ]);
    /** The results of exactly this text: what the quick pass decides on. */
    const exactResults = $derived(searching && resultsFor === searchText ? searchResults : null);
    const questions = $derived(instantQuestions(shownResults ?? []));

    function portal(node: HTMLElement): { destroy: () => void } {
        document.body.appendChild(node);
        return { destroy: () => node.remove() };
    }

    /**
     * On a phone the modal is a full-screen sheet. The on-screen keyboard
     * shrinks the VISUAL viewport, not the layout viewport: sized by `100vh`
     * or `inset: 0` the input row would sit under the keyboard. Follow the
     * visual viewport where there is one; `100dvh` otherwise. Elsewhere the
     * stylesheet centers it and no inline style is needed.
     */
    function placePanel(): void {
        if (window.innerWidth >= PHONE_MAX_WIDTH) {
            panelStyle = '';
            return;
        }
        const viewport = window.visualViewport;
        panelStyle = viewport
            ? `position: fixed; top: ${Math.round(viewport.offsetTop)}px; left: 0; width: 100%; height: ${Math.round(viewport.height)}px; max-width: none; border-radius: 0; border: 0;`
            : 'position: fixed; top: 0; left: 0; width: 100%; height: 100dvh; max-width: none; border-radius: 0; border: 0;';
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

    function slotInView(): boolean {
        if (!slotEl) return false;
        const rect = slotEl.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < window.innerHeight && rect.width > 0;
    }

    /**
     * @param fromSlot the click or key came from the slot: the modal grows out
     *   of it. Otherwise it fades in from the center.
     */
    async function openPanel(fromSlot = false): Promise<void> {
        recentSearches = getRecentSearches();
        if (open) return;
        // The conversation stays: reopening shows it again.
        chosenFilter = null;
        confirmingNew = false;
        const active = document.activeElement;
        openerEl = active instanceof HTMLElement && active !== document.body ? active : null;
        openedFromSlot = fromSlot;
        motionSlot = fromSlot && slotInView() ? slotEl : null;
        placePanel();
        // A page left open for hours: the conversation on screen is set aside too.
        if (messages.length > 0 && !waiting && setAsideIfQuiet(messages).length === 0) {
            clearConversation();
        }
        open = true;
        await tick();
        panelInputEl?.focus();
        if (!historyRequested && messages.length === 0 && !waiting) {
            historyRequested = true;
            historyLoad = restoreHistory();
        }
    }

    function cutoffKey(): string {
        const user = $page.data?.user;
        return `${HISTORY_CUTOFF_KEY}:${user?.userId ?? user?.username ?? 'anonymous'}`;
    }

    /**
     * Put the last turns of the stored conversation on screen, text only and
     * without entrance motion, scrolled to its end (a restored conversation is
     * not a new turn: nothing is pinned). A failure is silent: the empty state
     * shows. If the user already asked something, the history is dropped. If
     * they already typed (a search from `?q=`, the hero button, ⌘F or the
     * slot), the search keeps the panel: the earlier talk waits behind
     * "Continue earlier conversation" and their first question starts fresh.
     * Never rejects.
     */
    async function restoreHistory(): Promise<void> {
        emptyReady = false;
        const timer = setTimeout(() => (emptyReady = true), HISTORY_WAIT_MS);
        try {
            let cutoff: string | null = null;
            try {
                cutoff = localStorage.getItem(cutoffKey());
            } catch {
                /* localStorage may be unavailable: restore everything */
            }
            const { data: history, error } = await aiApi.getAssistantHistory(
                HISTORY_LIMIT,
                cutoff ?? undefined,
            );
            if (error || !history?.messages?.length || messages.length > 0 || waiting) return;
            const restored: BoxMessage[] = history.messages.map((message) => ({
                role: message.role,
                content: message.content,
                timestamp: new Date(message.createdAt),
                recommendedMovies: [],
                restored: true,
            }));
            if (draft.trim()) {
                const decision = gapDecision(lastMessageAt(restored), Date.now());
                earlier = decision === 'fresh' ? null : restored;
                freshStart = true;
                return;
            }
            messages = setAsideIfQuiet(restored);
            await tick();
            if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
        } catch {
            /* non-fatal: the empty state shows */
        } finally {
            clearTimeout(timer);
            emptyReady = true;
        }
    }

    /**
     * A first question or answered chip waits (at most HISTORY_WAIT_MS) for the
     * history call the open started, so the quiet-gap decision runs before the
     * turn instead of the old talk landing above it later.
     */
    async function awaitHistory(): Promise<void> {
        if (!historyLoad) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
            historyLoad,
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, HISTORY_WAIT_MS);
            }),
        ]);
        clearTimeout(timer);
    }

    /** The first turn after a quiet gap starts the new conversation for good. */
    function applyFreshStart(): void {
        if (!freshStart) return;
        freshStart = false;
        earlier = null;
        setHistoryCutoff();
    }

    /**
     * Closing starts the close transition (the modal stays mounted until it
     * ends); focus goes back to what opened it then, see `onPanelClosed`.
     * Focus alone never opens the modal (see the slot markup), so this cannot
     * reopen it.
     */
    function closePanel(): void {
        if (!open) return;
        confirmingNew = false;
        open = false;
    }

    /**
     * Focus returns to what had it before opening: the slot's input when the
     * modal opened from the slot (a chip may have been clicked), else the
     * element that was focused (a hero button). The modal's own focus trap
     * does the same on removal; this makes it certain.
     */
    function onPanelClosed(event: Event): void {
        // `outroend` bubbles: a chip or status step leaving inside the open
        // modal fires it too, and must not pull focus out of it.
        if (event.target !== event.currentTarget || open) return;
        queueMicrotask(() => {
            const target = openedFromSlot ? slotInputEl : openerEl?.isConnected ? openerEl : null;
            target?.focus();
        });
    }

    /** Start over: the first click asks, "Confirm" clears the conversation. */
    async function askNewConversation(): Promise<void> {
        confirmingNew = true;
        await tick();
        confirmButtonEl?.focus();
    }

    function cancelNewConversation(): void {
        confirmingNew = false;
        panelInputEl?.focus();
    }

    function clearConversation(): void {
        messages = [];
        liveBlocks = [];
        errorText = '';
        lastFailed = null;
        pinned = false;
        spacerHeight = 0;
    }

    /** Hide what came before from the history call, across reloads. Nothing is deleted. */
    function setHistoryCutoff(): void {
        try {
            localStorage.setItem(cutoffKey(), new Date().toISOString());
        } catch {
            /* localStorage may be unavailable (private mode / quota): non-fatal */
        }
    }

    /**
     * After a quiet gap the conversation is set aside (kept for "Continue
     * earlier conversation" for a day) and an empty one is returned; else the
     * list as it was.
     */
    function setAsideIfQuiet(list: BoxMessage[]): BoxMessage[] {
        const decision = gapDecision(lastMessageAt(list), Date.now());
        if (decision === 'continue') return list;
        earlier = decision === 'fresh-resumable' ? list : null;
        freshStart = true;
        return [];
    }

    async function continueEarlier(): Promise<void> {
        if (!earlier || waiting) return;
        messages = earlier;
        earlier = null;
        freshStart = false;
        await tick();
        if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
        panelInputEl?.focus();
    }

    function newConversation(): void {
        // A question still waiting for its answer is dropped with the conversation.
        stopWaiting();
        confirmingNew = false;
        clearConversation();
        draft = '';
        earlier = null;
        freshStart = false;
        // Stays cleared across reloads: the history call only returns what came after.
        setHistoryCutoff();
        panelInputEl?.focus();
    }

    function onPanelKeydown(event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            event.stopPropagation();
            // Escape answers the question first: it cancels "Start over?".
            if (confirmingNew) cancelNewConversation();
            else if (stripShown) {
                stripHiddenFor = stripText;
                stripActive = -1;
            } else closePanel();
        }
    }

    /**
     * The titles an answer can link to: the ones the server recommended, or
     * the cards shown with it (while streaming, the cards that arrived so far).
     */
    function answerMovies(
        recommended: readonly RecommendedMovie[] | undefined,
        blocks: readonly AssistantUiBlock[] | undefined,
    ): RecommendedMovie[] {
        if (recommended && recommended.length > 0) return [...recommended];
        return (blocks ?? []).flatMap((block) => (block.type === 'cards' ? block.items : []));
    }

    /** Empty room under the latest turn, so its question can sit at the top. */
    let spacerHeight = $state(0);
    let spacerEl = $state<HTMLElement>();
    /** The reader scrolled since the question was pinned: stop following the text. */
    let readerScrolled = false;
    /** A turn of this session is pinned: the spacer gives it room. A restored conversation has none. */
    let pinned = false;

    function latestQuestion(): HTMLElement | null {
        const all = scrollEl?.querySelectorAll<HTMLElement>('.box-question');
        return all && all.length > 0 ? all[all.length - 1] : null;
    }

    /**
     * Room under the latest turn: enough that its question can sit at the top
     * of the panel while the answer grows below it, and none once the answer
     * fills the panel. The spacer's own top does not depend on its height.
     */
    function updateSpacer(): void {
        const question = latestQuestion();
        if (!pinned || !scrollEl || !spacerEl || !question) {
            spacerHeight = 0;
            return;
        }
        const turnHeight = spacerEl.offsetTop - question.offsetTop;
        spacerHeight = Math.max(0, scrollEl.clientHeight - turnHeight - 12);
    }

    /**
     * A new turn: its question moves to the top of the panel and the answer
     * grows down from there, so nothing has to scroll while it is read.
     */
    function pinLatestQuestion(): void {
        readerScrolled = false;
        pinned = true;
        void tick().then(() => {
            updateSpacer();
            const question = latestQuestion();
            if (!scrollEl || !question) return;
            scrollEl.scrollTo({
                top: Math.max(0, question.offsetTop - 8),
                behavior: reducedMotion ? 'auto' : 'smooth',
            });
        });
    }

    /**
     * Keep the newest line of a long answer in view while it streams, unless
     * the reader scrolled. Cards below the text are never scrolled to.
     */
    function followText(): void {
        if (readerScrolled) return;
        void tick().then(() => {
            updateSpacer();
            const text = scrollEl?.querySelector<HTMLElement>('[data-streaming-answer]');
            if (!scrollEl || !text) return;
            const bottom = text.offsetTop + text.offsetHeight;
            const visibleBottom = scrollEl.scrollTop + scrollEl.clientHeight;
            if (bottom > visibleBottom - 16)
                scrollEl.scrollTop = bottom - scrollEl.clientHeight + 24;
        });
    }

    function noteReaderScroll(): void {
        if (waiting) readerScrolled = true;
    }

    /**
     * While the modal is open it counts as an overlay for the app's floating
     * controls: the mobile sidebar toggle (z 2000) hides as it does under the
     * search overlay, instead of covering the modal's close button.
     */
    $effect(() => {
        if (!open) return;
        return registerSearchOverlay();
    });

    /**
     * The page behind the modal does not scroll while it is open (the panel
     * itself contains its overscroll). Restored on close and on unmount.
     */
    $effect(() => {
        if (!open) return;
        const previous = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = previous;
        };
    });

    /** Wheel or touch scrolling while an answer streams means the reader took over. */
    $effect(() => {
        const el = scrollEl;
        if (!el) return;
        el.addEventListener('wheel', noteReaderScroll, { passive: true });
        el.addEventListener('touchmove', noteReaderScroll, { passive: true });
        return () => {
            el.removeEventListener('wheel', noteReaderScroll);
            el.removeEventListener('touchmove', noteReaderScroll);
        };
    });

    /** Cards and text that arrive change the turn's height: keep the room right. */
    $effect(() => {
        void messages.length;
        void liveBlocks.length;
        void waiting;
        void tick().then(updateSpacer);
    });

    function handleBlock(block: AssistantUiBlock): void {
        // Asked for directly ("play X"): the server marks it `auto`, and only
        // a link to the player is ever followed.
        // The user may have closed the modal while the model was still working:
        // then nothing navigates (the card stays in the answer to click).
        if (
            open &&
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
        void tick().then(updateSpacer);
    }

    /** The answer is complete: it takes the streamed one's place in one update. */
    function finishAnswer(done: {
        response: string;
        recommendedMovies?: RecommendedMovie[];
        uiBlocks?: AssistantUiBlock[];
    }): void {
        // Blocks were rendered as they arrived; a non-streaming answer
        // delivers them here instead.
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
                streamed: streamingText.length > 0,
                uiBlocks:
                    hasCards || movies.length === 0
                        ? blocks
                        : [{ type: 'cards', layout: 'carousel', items: movies }, ...blocks],
            },
        ];
        waiting = false;
        streamingText = '';
        liveBlocks = [];
        stopStallTimer();
        announcement = m.home_assistant_answer_ready();
    }

    /** A failed send: say so, and keep the question for "Try again". */
    function failSend(question: string, message: string): void {
        errorText = message;
        lastFailed = { text: question };
    }

    /**
     * One-time fallback to the non-streaming endpoint (proxies without SSE).
     * Only reached when the stream failed with a network-ish error BEFORE any
     * frame arrived.
     */
    async function sendNonStreaming(
        question: string,
        history: Array<{ role: 'user' | 'assistant'; content: string }>,
        origin: aiApi.AssistantTurnOrigin,
    ): Promise<void> {
        try {
            const { data: answer, error } = await aiApi.sendAssistantMessage(question, history, {
                ui: true,
                origin,
                surface: 'home',
            });
            if (error || !answer) throw new Error(String(error ?? 'No answer'));
            finishAnswer(answer);
        } catch {
            failSend(question, m.home_assistant_error());
        }
    }

    /** Nothing arrived for a while: the stall timer starts over. */
    function noteFrame(): void {
        clearTimeout(stallTimer);
        stalled = false;
        stallTimer = setTimeout(() => {
            stalled = true;
            announcement = m.home_assistant_stalled();
        }, STALL_MS);
    }

    function stopStallTimer(): void {
        clearTimeout(stallTimer);
        stallTimer = undefined;
        stalled = false;
    }

    /** Streamed text becomes visible: once per animation frame, in order. */
    function flushText(): void {
        if (flushFrame) {
            cancelAnimationFrame(flushFrame);
            flushFrame = 0;
        }
        if (!pendingText) return;
        const text = pendingText;
        pendingText = '';
        // The answer is coming: the search is over.
        clearSteps();
        streamingText += text;
        followText();
    }

    /**
     * Deltas arrive faster than frames: buffer them and render (and re-render
     * the growing paragraph, and follow it) once per frame. Everything else
     * that arrives flushes first, so the order is kept.
     */
    function queueText(delta: string): void {
        pendingText += delta;
        if (flushFrame) return;
        if (typeof requestAnimationFrame !== 'function') {
            flushText();
            return;
        }
        flushFrame = requestAnimationFrame(() => {
            flushFrame = 0;
            flushText();
        });
    }

    function dropPendingText(): void {
        if (flushFrame) cancelAnimationFrame(flushFrame);
        flushFrame = 0;
        pendingText = '';
    }

    /** Nothing is waiting any more: back to the idle input. */
    function endWaiting(): void {
        dropPendingText();
        stopStallTimer();
        waiting = false;
        clearSteps();
        streamingText = '';
        liveBlocks = [];
        void tick().then(updateSpacer);
    }

    /**
     * "Stop" (and "New conversation") while an answer is on its way: the
     * request is aborted, whatever still arrives is ignored, and no error shows.
     */
    function stopWaiting(): void {
        const controller = abortController;
        if (!controller) return;
        abortController = null;
        controller.abort();
        endWaiting();
        panelInputEl?.focus();
    }

    /**
     * @param origin `typed` for what the user wrote in the input; `chip` for a
     *   suggestion or follow-up button, a link's `?q=` or a retry. A chip's
     *   text may have been written by a model (or a link), so the server lets
     *   a chip turn change nothing without a confirmation card.
     * @param options `fromSlot`: the modal grows out of the slot. `retry`: the
     *   question is already on screen (its send failed): do not add it again.
     */
    async function send(
        text: string,
        origin: aiApi.AssistantTurnOrigin,
        options: { fromSlot?: boolean; retry?: boolean } = {},
    ): Promise<void> {
        const question = text.trim();
        if (!question || waiting || question.length > MAX_MESSAGE_LENGTH) return;
        await openPanel(options.fromSlot === true);
        await awaitHistory();
        // Another turn started while the history was awaited.
        if (waiting) return;
        applyFreshStart();
        const retrying = options.retry === true && messages.at(-1)?.role === 'user';
        const history = aiApi.assistantHistoryToSend(
            retrying ? messages.slice(0, -1) : messages,
            data.historyTurns ?? DEFAULT_HISTORY_TURNS,
        );
        if (!retrying) {
            messages = [...messages, { role: 'user', content: question, timestamp: new Date() }];
        }
        draft = '';
        errorText = '';
        lastFailed = null;
        announcement = '';
        waiting = true;
        clearSteps();
        streamingText = '';
        liveBlocks = [];
        pinLatestQuestion();

        const controller = new AbortController();
        abortController = controller;
        // Stopped, replaced or unmounted: whatever still arrives is ignored.
        const current = (): boolean => !controller.signal.aborted;
        noteFrame();
        let finished = false;
        // Any status, text or card means the stream works: a later failure is
        // then not worth a non-streaming retry.
        let sawFrame = false;
        try {
            await aiApi.sendAssistantMessageStream(
                { message: question, history, ui: true, origin, surface: 'home' },
                {
                    onStatus: (status) => {
                        if (!current()) return;
                        sawFrame = true;
                        noteFrame();
                        flushText();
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
                        if (!current()) return;
                        sawFrame = true;
                        noteFrame();
                        queueText(delta);
                    },
                    onUi: (block) => {
                        if (!current()) return;
                        sawFrame = true;
                        noteFrame();
                        flushText();
                        handleBlock(block);
                    },
                    onDone: (done) => {
                        if (!current()) return;
                        flushText();
                        finished = true;
                        finishAnswer(done);
                    },
                    onError: (err) => {
                        if (!current()) return;
                        dropPendingText();
                        stopStallTimer();
                        finished = true;
                        failSend(
                            question,
                            err.status === HTTP_TOO_MANY_REQUESTS
                                ? m.home_assistant_error_too_fast()
                                : m.home_assistant_error(),
                        );
                    },
                },
                controller.signal,
            );
            if (!finished && current()) failSend(question, m.home_assistant_error());
        } catch (err) {
            const aborted = !current() || (err instanceof Error && err.name === 'AbortError');
            if (!aborted) {
                if (sawFrame) failSend(question, m.home_assistant_error());
                else await sendNonStreaming(question, history, origin);
            }
        } finally {
            // A stop or a newer turn already cleaned up and owns the state now.
            if (abortController === controller) {
                abortController = null;
                endWaiting();
            }
        }
    }

    /** "Try again" on the error line: the same question, as a chip turn (like a retry always was). */
    function retryLast(): void {
        const failed = lastFailed;
        if (!failed || waiting) return;
        void send(failed.text, 'chip', { retry: true });
    }

    /**
     * A chip the server already answered: show its text as the user's message
     * and its answer with the card as the reply. No request is made, so there
     * is nothing to wait for; the turns count as history for a follow-up.
     */
    async function showResolved(
        chip: Extract<HomeChip, { kind: 'resolved' }>,
        fromSlot = false,
    ): Promise<void> {
        if (waiting) return;
        await openPanel(fromSlot);
        await awaitHistory();
        if (waiting) return;
        applyFreshStart();
        const now = new Date();
        messages = [
            ...messages,
            { role: 'user', content: chip.text, timestamp: now },
            { role: 'assistant', content: chip.answer, timestamp: now, uiBlocks: chip.ui },
        ];
        errorText = '';
        pinLatestQuestion();
    }

    /** A click on a chip: answered ones show at once, the others start a question. */
    function chooseChip(chip: HomeChip, fromSlot = false): void {
        if (chip.kind === 'resolved') void showResolved(chip, fromSlot);
        else void send(chipLabel(chip), 'chip', { fromSlot });
    }

    /**
     * Opens the modal from outside the slot (a hero button, `/`, a link) and,
     * with a question, sends it. A question from outside is sent as a chip
     * turn: a link can carry any text, so it changes nothing without a
     * confirmation card.
     */
    export async function openAssistant(question?: string): Promise<void> {
        const text = question?.trim();
        if (text) await send(text, 'chip');
        else await openPanel(false);
    }

    /**
     * Opens the modal in search mode (the hero's Search button, ⌘F, `?q=`):
     * the text, when given, is the draft, so its results show; nothing is sent.
     */
    export async function openSearch(query?: string): Promise<void> {
        const text = query?.trim();
        if (text) draft = text.slice(0, MAX_MESSAGE_LENGTH);
        await openPanel(false);
    }

    function isEditable(target: EventTarget | null): boolean {
        return (
            target instanceof HTMLElement &&
            (target.isContentEditable ||
                target.tagName === 'INPUT' ||
                target.tagName === 'TEXTAREA' ||
                target.tagName === 'SELECT')
        );
    }

    /** `/` opens the assistant, unless the user is typing or another dialog is open. */
    function onWindowKeydown(event: KeyboardEvent): void {
        if (
            event.key !== '/' ||
            event.defaultPrevented ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            event.isComposing ||
            open ||
            isEditable(event.target) ||
            document.querySelector('[aria-modal="true"]')
        ) {
            return;
        }
        event.preventDefault();
        void openPanel(false);
    }

    function onInputKeydown(event: KeyboardEvent): void {
        const results = shownResults ?? [];
        const playPicked = event.key === 'Enter' && (event.metaKey || event.ctrlKey);
        // The strip above a conversation: arrows pick a row, Enter opens it,
        // and without a pick Enter sends the text on as a follow-up.
        if (stripShown && !event.isComposing && !draft.includes('\n')) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                const next = stripActive + step;
                stripActive =
                    next < -1 ? stripRows.length - 1 : next >= stripRows.length ? -1 : next;
                document.getElementById(stripOptionId(stripActive))?.scrollIntoView({
                    block: 'nearest',
                });
                return;
            }
            if (event.key === 'Enter' && !event.shiftKey && stripActive >= 0) {
                event.preventDefault();
                const item = stripRows[stripActive];
                if (item) {
                    if (playPicked) playResult(item, stripText);
                    else openResult(item, stripText);
                }
                return;
            }
        }
        // A multi-line draft keeps the arrow keys for moving the caret.
        if (searching && results.length > 0 && !event.isComposing && !draft.includes('\n')) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                // -1 (the text itself) is part of the cycle: back to asking.
                const next = activeResult + step;
                activeResult = next < -1 ? results.length - 1 : next >= results.length ? -1 : next;
                document.getElementById(resultOptionId(activeResult))?.scrollIntoView({
                    block: 'nearest',
                });
                return;
            }
            // Only while the list on screen is the list for this text: a pick
            // must not open a row that was swapped underneath it.
            if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                activeResult >= 0 &&
                resultsFor === resultsKey
            ) {
                event.preventDefault();
                const item = results[activeResult];
                if (item) {
                    if (playPicked) playResult(item);
                    else openResult(item);
                }
                return;
            }
        }
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            void send(draft, 'typed');
        }
    }

    /** Open a search result the way the ⌘F overlay does (modal, player, album…). */
    /** Recent searches, the same list the search overlay keeps. */
    let recentSearches = $state<string[]>([]);

    function useRecent(query: string): void {
        draft = query;
        panelInputEl?.focus();
    }

    function clearRecent(): void {
        clearRecentSearches();
        recentSearches = [];
    }

    function openResult(item: SearchResultItem, query = searchText): void {
        // Opening a result means the text found something: keep it, as the overlay does.
        recentSearches = addRecentSearch(query);
        const uiItem = transformSearchItem(item, query);
        closePanel();
        getItemOpenHandler(uiItem.mediaType)(uiItem, { closeSearch: closePanel });
    }

    /** The row's Play button: start the title in the player, as the overlay does. */
    function playResult(item: SearchResultItem, query = searchText): void {
        const uiItem = transformSearchItem(item, query);
        const playId = getPlayableId(uiItem);
        if (!playId) {
            openResult(item, query);
            return;
        }
        recentSearches = addRecentSearch(query);
        closePanel();
        void navigateToWatch(playId);
    }

    function openAllResults(): void {
        const query = searchText;
        recentSearches = addRecentSearch(query);
        closePanel();
        onopensearch?.(query);
    }

    /**
     * The short answer for the text typed so far: one read-only round, not
     * stored, thrown away when the text changes. A failure just leaves the
     * results; a refusal (daily limit, assistant unavailable) turns it off.
     */
    async function runQuickPass(text: string): Promise<void> {
        quickController?.abort();
        const controller = new AbortController();
        quickController = controller;
        quickTriedFor = text;
        quick = { status: 'loading', partial: '' };
        let partial = '';
        try {
            await aiApi.sendAssistantMessageStream(
                { message: text, ui: false, origin: 'typed', surface: 'home_quick' },
                {
                    onStatus: (status) => {
                        // A new model round: earlier text was a preamble.
                        if (status.phase === 'model') partial = '';
                    },
                    onText: (delta) => {
                        if (quickFor !== text) return;
                        partial += delta;
                        quick = { status: 'loading', partial };
                    },
                    onDone: (done) => {
                        const answer = {
                            text: done.response.trim(),
                            recommendedMovies: done.recommendedMovies ?? [],
                        };
                        if (!answer.text) {
                            if (quickFor === text) quick = { status: 'idle' };
                            return;
                        }
                        quickCache.set(text, answer);
                        quickPauseMs = QUICK_PAUSE_MS;
                        if (quickFor === text) quick = { status: 'done', answer };
                    },
                    onError: (err) => {
                        if (err.status !== undefined && QUICK_REFUSAL_STATUSES.has(err.status)) {
                            quickOff = true;
                        }
                        if (quickFor === text) quick = { status: 'idle' };
                    },
                },
                controller.signal,
            );
        } catch {
            if (quickFor === text && !controller.signal.aborted) quick = { status: 'idle' };
        } finally {
            if (quickController === controller) quickController = null;
            // The stream closed without an answer or an error: not "loading" for ever.
            if (quickFor === text && !controller.signal.aborted && quick.status === 'loading') {
                quick = { status: 'idle' };
            }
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
        if (draft.trim()) void send(draft, 'typed', { fromSlot: true });
        else void openPanel(true);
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

    $effect(() => () => {
        abortController?.abort();
        dropPendingText();
        clearTimeout(stallTimer);
    });
    $effect(() => () => quickController?.abort());

    // Library and guide results for the text, shortly after each keystroke.
    // Earlier results stay on screen until the new ones arrive.
    $effect(() => {
        const text = searchText;
        activeResult = -1;
        if (text.length < MIN_SEARCH_LENGTH) {
            searchResults = null;
            resultsFor = '';
            programResults = [];
            searchLoading = false;
            return;
        }
        const filter = activeFilter;
        const parsed = parseSearchText(text, filter);
        const numbered = parsed.season !== undefined || parsed.episode !== undefined;
        const withLibrary = filter !== 'tv';
        const withGuide = hasLiveTv && (filter === 'all' || filter === 'tv');
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            searchLoading = true;
            const [library, guide, episodeNumbers] = await Promise.all([
                withLibrary
                    ? contentApi
                          .search(parsed.query, {
                              limit:
                                  filter === 'all'
                                      ? SEARCH_FETCH_LIMIT
                                      : numbered
                                        ? NUMBERED_EPISODE_LIMIT
                                        : FILTERED_RESULT_LIMIT,
                              types: filter === 'all' ? undefined : FILTER_TYPES[filter],
                              signal: controller.signal,
                          })
                          .catch(() => null)
                    : Promise.resolve({ data: { items: [] } }),
                withGuide ? searchPrograms(text, 30).catch(() => null) : Promise.resolve(null),
                // Season and episode numbers, for "Folge 8" and the row labels.
                filter === 'episode'
                    ? searchEpisodeNumbers(parsed.query, {
                          limit: NUMBERED_EPISODE_LIMIT,
                          signal: controller.signal,
                      }).catch(() => null)
                    : Promise.resolve(null),
            ]);
            if (controller.signal.aborted) return;
            activeResult = -1;
            const fetched = library?.data?.items
                ? withEpisodeNumbers(library.data.items, episodeNumbers?.data?.items ?? [])
                : undefined;
            const items = fetched
                ? rankNumberedEpisodes(fetched, parsed).slice(
                      0,
                      filter === 'all' ? SEARCH_FETCH_LIMIT : FILTERED_RESULT_LIMIT,
                  )
                : undefined;
            searchResults = items ?? [];
            // A failed search is not "nothing matches": leave it undecided, so
            // the quick pass does not take it for a title missing from the library.
            // A narrowed list says nothing about the rest of the library either.
            resultsFor = items && filter === 'all' ? text : items ? `${filter}:${text}` : '';
            programResults = guide?.data
                ? groupProgramAirings(guide.data.items).slice(
                      0,
                      filter === 'tv' ? PROGRAM_FILTER_LIMIT : PROGRAM_RESULT_LIMIT,
                  )
                : [];
            searchLoading = false;
        }, SEARCH_DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    });

    // The strip's rows: library only, a few, shortly after each keystroke.
    $effect(() => {
        const text = stripText;
        stripActive = -1;
        if (!text) {
            stripResults = [];
            stripResultsFor = '';
            return;
        }
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            const library = await contentApi
                .search(text, { limit: SEARCH_FETCH_LIMIT, signal: controller.signal })
                .catch(() => null);
            if (controller.signal.aborted) return;
            const items = library?.data?.items;
            // A failed search leaves the strip as it was rather than empty.
            if (!items) return;
            stripResults = groupEpisodes(items, STRIP_RESULT_LIMIT).items;
            stripResultsFor = text;
        }, SEARCH_DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    });

    // The quick answer: after a pause in typing, when the text is more than a
    // title the results already show (see shouldAutoAsk). The pause counts
    // from the last keystroke, not from when the results arrived.
    $effect(() => {
        const text = searching ? searchText : '';
        const results = exactResults;
        const off = quickOff;
        if (text !== quickFor) {
            if (quickController) {
                // Thrown away mid-answer: wait longer before the next one.
                quickController.abort();
                quickPauseMs = QUICK_PAUSE_AFTER_ABORT_MS;
            }
            quickController = null;
            quickFor = text;
            quickTypedAt = Date.now();
            const cached = text ? quickCache.get(text) : undefined;
            quick = cached ? { status: 'done', answer: cached } : { status: 'idle' };
        }
        if (!text || off || quickTriedFor === text || untrack(() => quick.status) !== 'idle') {
            return;
        }
        const wait = Math.max(0, quickTypedAt + quickPauseMs - Date.now());
        const timer = setTimeout(() => {
            if (quickFor !== text || quickController || !shouldAutoAsk(text, results)) return;
            if (quickBudget.take()) void runQuickPass(text);
        }, wait);
        return () => clearTimeout(timer);
    });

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

<svelte:window onkeydown={onWindowKeydown} />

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
                aria-keyshortcuts="/"
                onclick={() => void openPanel(true)}
                oninput={() => void openPanel(true)}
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
        {#if draft === '' && !slotFocused && !open}
            <!-- The shortcut, shown like the search button's (⌘F) hint; not on a phone. -->
            <kbd class="slot-kbd" aria-hidden="true" data-testid="home-assistant-shortcut">/</kbd>
        {/if}
        <button
            type="button"
            class="slot-send"
            aria-label={m.home_assistant_send()}
            aria-expanded={open}
            aria-controls={PANEL_ID}
            onclick={() =>
                draft.trim()
                    ? void send(draft, 'typed', { fromSlot: true })
                    : void openPanel(true)}>
            <Icon src={PaperAirplane} class="w-5 h-5" aria-hidden="true" />
        </button>
    </div>
    <div class="slot-chips" role="group" aria-label={m.home_assistant_suggestions()} use:dragScroll>
        {#each data.chips as chip, chipIndex (chipIndex)}
            <button
                type="button"
                class="slot-chip"
                aria-haspopup="dialog"
                onclick={() => chooseChip(chip, true)}>
                {chipLabel(chip)}
            </button>
        {/each}
    </div>
</div>

{#if open}
    <div
        use:portal
        class="home-assistant-layer"
        style="z-index: {Z.ASSISTANT}"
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
            in:panelIn={{ slot: motionSlot }}
            out:panelOut={{ slot: motionSlot }}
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
                    {#if confirmingNew}
                        <span class="text-sm text-surface-300">
                            {m.home_assistant_new_confirm()}
                        </span>
                        <button
                            type="button"
                            class="btn btn-sm variant-filled-primary"
                            bind:this={confirmButtonEl}
                            onclick={newConversation}>
                            {m.confirm()}
                        </button>
                        <button
                            type="button"
                            class="btn btn-sm variant-ghost-surface"
                            onclick={cancelNewConversation}>
                            {m.cancel()}
                        </button>
                    {:else if messages.length > 0}
                        <button
                            type="button"
                            class="btn btn-sm variant-ghost-surface"
                            onclick={() => void askNewConversation()}>
                            {m.home_assistant_new_conversation()}
                        </button>
                    {/if}
                    <button
                        type="button"
                        class="btn btn-sm variant-ghost-surface p-1"
                        aria-label={m.home_assistant_close()}
                        onclick={closePanel}>
                        <Icon src={XMark} class="w-5 h-5" aria-hidden="true" />
                    </button>
                </span>
            </header>

            <!-- One persistent live region: "answer ready" / "taking longer" are
                 set into it, so a screen reader hears them once and the
                 streaming text itself is never re-read. -->
            <div
                class="sr-only"
                role="status"
                aria-live="polite"
                data-testid="home-assistant-announce">
                {announcement}
            </div>

            <div class="panel-scroll" bind:this={scrollEl}>
                {#if searching}
                    <BoxSearch
                        query={searchText}
                        results={shownResults}
                        programs={programResults}
                        loading={searchLoading}
                        settled={resultsFor === resultsKey}
                        filter={activeFilter}
                        {filters}
                        hiddenEpisodes={grouped?.hiddenEpisodes ?? 0}
                        onfilter={(next) => {
                            chosenFilter = next;
                            panelInputEl?.focus();
                        }}
                        {quick}
                        {questions}
                        activeIndex={activeResult}
                        {chatbotName}
                        listboxId={RESULTS_ID}
                        optionId={resultOptionId}
                        onopen={(item) => openResult(item)}
                        onplay={(item) => playResult(item)}
                        onask={(text) => void send(text, 'chip')}
                        onthink={() => void send(searchText, 'typed')}
                        onall={openAllResults}
                        onmovieclick={handleMovieClick} />
                {:else if messages.length === 0 && !waiting && emptyReady}
                    {#if earlier}
                        <button
                            type="button"
                            class="continue-earlier"
                            data-testid="home-assistant-continue-earlier"
                            onclick={() => void continueEarlier()}>
                            <Icon src={ArrowUturnLeft} class="h-3.5 w-3.5" aria-hidden="true" />
                            {m.home_assistant_continue_earlier()}
                        </button>
                    {/if}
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
                    <!-- Shared with the search overlay: the same list in both places. -->
                    {#if recentSearches.length > 0}
                        <section class="recent" data-testid="home-assistant-recent">
                            <div class="recent-head">
                                <h3 class="recent-title">{m.search_recent_searches()}</h3>
                                <button type="button" class="recent-clear" onclick={clearRecent}>
                                    {m.search_clear_recent()}
                                </button>
                            </div>
                            {#each recentSearches as recent (recent)}
                                <button
                                    type="button"
                                    class="recent-item"
                                    onclick={() => useRecent(recent)}>
                                    <Icon
                                        src={MagnifyingGlass}
                                        class="w-4 h-4 shrink-0 text-surface-400"
                                        aria-hidden="true" />
                                    <span class="truncate">{recent}</span>
                                </button>
                            {/each}
                        </section>
                    {/if}
                {/if}

                {#each messages as message, messageIndex (messageIndex)}
                    {#if message.role === 'user'}
                        <p class="box-question" class:panel-enter={!message.restored}>
                            {message.content}
                        </p>
                    {:else}
                        <div class:panel-enter={!message.streamed && !message.restored}>
                            <BoxAnswer
                                content={message.content}
                                movies={answerMovies(message.recommendedMovies, message.uiBlocks)}
                                onmovieclick={handleMovieClick} />
                        </div>
                        {#if message.uiBlocks?.length}
                            <div class="panel-blocks" class:panel-enter={!message.blocksShownLive}>
                                <AssistantUiBlocks
                                    blocks={message.uiBlocks}
                                    cardVariant="tile"
                                    {hasRequestPermission}
                                    interactive={!waiting && messageIndex === lastAssistantIndex}
                                    onfollowup={(text) => void send(text, 'chip')}
                                    onplay={handlePlay}
                                    onrequest={handleRequest}
                                    onmovieclick={handleMovieClick} />
                            </div>
                        {/if}
                    {/if}
                {/each}

                {#if waiting}
                    <!-- The answer takes the place it will keep: text (or the search
                         steps) first, cards under it, so arriving cards never move
                         the line being read. Only the steps / thinking line is a
                         live region; the streaming text is busy, and "answer
                         ready" is announced once when it settles. -->
                    <div class="panel-waiting" data-testid="home-assistant-waiting">
                        {#if streamingText}
                            <div data-streaming-answer>
                                <BoxAnswer
                                    content={streamingText}
                                    movies={answerMovies(undefined, liveBlocks)}
                                    streaming
                                    onmovieclick={handleMovieClick} />
                            </div>
                        {:else}
                            <div
                                class="panel-status"
                                role="status"
                                data-testid="home-assistant-status">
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
                    {#if stalled}
                        <p class="panel-stalled" data-testid="home-assistant-stalled">
                            <span>{m.home_assistant_stalled()}</span>
                            <button
                                type="button"
                                class="btn btn-sm variant-ghost-surface"
                                data-testid="home-assistant-stop"
                                onclick={stopWaiting}>
                                {m.home_assistant_stop()}
                            </button>
                        </p>
                    {/if}
                    {#if liveBlocks.length > 0}
                        <div
                            class="panel-blocks panel-enter"
                            data-testid="home-assistant-live-blocks">
                            <AssistantUiBlocks
                                blocks={liveBlocks}
                                cardVariant="tile"
                                {hasRequestPermission}
                                interactive={false}
                                onplay={handlePlay}
                                onrequest={handleRequest}
                                onmovieclick={handleMovieClick} />
                        </div>
                    {/if}
                {/if}

                {#if errorText}
                    <p
                        class="text-warning-400 text-sm flex flex-wrap items-center gap-3"
                        role="alert">
                        <span>{errorText}</span>
                        {#if lastFailed}
                            <button
                                type="button"
                                class="btn btn-sm variant-ghost-surface"
                                data-testid="home-assistant-retry"
                                onclick={retryLast}>
                                {m.home_assistant_retry()}
                            </button>
                        {/if}
                    </p>
                {/if}
                {#if messages.length > 0 || waiting}
                    <div
                        class="turn-spacer"
                        bind:this={spacerEl}
                        style:height="{spacerHeight}px"
                        aria-hidden="true">
                    </div>
                {/if}
            </div>

            {#if stripShown}
                <BoxStrip
                    query={stripText}
                    {chatbotName}
                    results={stripRows}
                    activeIndex={stripActive}
                    listboxId={STRIP_ID}
                    optionId={stripOptionId}
                    onopen={(item) => openResult(item, stripText)}
                    onplay={(item) => playResult(item, stripText)} />
            {/if}

            <form
                class="panel-input-row"
                onsubmit={(event) => {
                    event.preventDefault();
                    void send(draft, 'typed');
                }}>
                <!-- Search until a conversation starts, then the assistant's mark. -->
                <Icon
                    src={messages.length > 0 ? Sparkles : MagnifyingGlass}
                    class="panel-input-icon w-4 h-4"
                    aria-hidden="true" />
                <textarea
                    bind:this={panelInputEl}
                    bind:value={draft}
                    data-autofocus
                    rows="1"
                    maxlength={MAX_MESSAGE_LENGTH}
                    placeholder={m.home_assistant_placeholder()}
                    aria-label={m.home_assistant_label({ name: chatbotName })}
                    role={searching || stripShown ? 'combobox' : undefined}
                    aria-expanded={searching
                        ? (shownResults?.length ?? 0) > 0
                        : stripShown || undefined}
                    aria-autocomplete={searching || stripShown ? 'list' : undefined}
                    aria-controls={searching ? RESULTS_ID : stripShown ? STRIP_ID : undefined}
                    aria-activedescendant={searching && activeResult >= 0
                        ? resultOptionId(activeResult)
                        : stripShown && stripActive >= 0
                          ? stripOptionId(stripActive)
                          : undefined}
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

    /* More chips past an edge: fade that edge (set by the dragScroll action). */
    .slot-chips:global([data-overflow-end]) {
        mask-image: linear-gradient(to right, #000 calc(100% - 3rem), transparent);
    }

    .slot-chips:global([data-overflow-start]) {
        mask-image: linear-gradient(to right, transparent, #000 3rem);
    }

    .slot-chips:global([data-overflow-start][data-overflow-end]) {
        mask-image: linear-gradient(
            to right,
            transparent,
            #000 3rem,
            #000 calc(100% - 3rem),
            transparent
        );
    }

    .slot-chips:global([data-dragging]) {
        cursor: grabbing;
        user-select: none;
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

    /* Fingertips: 44px targets. The slot stays a fixed height (per device),
       it just is taller than with a mouse. */
    @media (pointer: coarse) {
        .home-assistant-slot {
            height: 6.75rem;
        }

        .slot-chips,
        .slot-chip {
            height: 2.75rem;
        }

        .slot-send {
            width: 2.75rem;
            height: 2.75rem;
        }

        .recent-clear,
        .recent-item,
        .continue-earlier {
            min-height: 2.75rem;
        }
    }

    /* The layer: out of the page flow entirely; the modal sits centered in it. */
    .home-assistant-layer {
        position: fixed;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 1rem;
    }

    .home-assistant-backdrop {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        /* The search overlay's backdrop (bg-black/90 + blur-sm). */
        background: rgb(0 0 0 / 0.9);
        cursor: default;
    }

    @supports (backdrop-filter: blur(1px)) {
        .home-assistant-backdrop {
            backdrop-filter: blur(4px);
        }
    }

    /* As wide as the search overlay (max-w-3xl), tall, centered; the same
       rounded corners and surface. Under 640px placePanel() makes it a sheet. */
    .home-assistant-panel {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        width: 100%;
        max-width: 48rem;
        height: min(85vh, 52rem);
        padding: 1rem;
        border-radius: 1rem;
        border: 1px solid rgb(var(--color-surface-600-rgb) / 0.5);
        background: var(--color-surface-900);
        box-shadow: 0 25px 50px -12px rgb(0 0 0 / 0.5);
        outline: none;
    }

    @supports (height: 1dvh) {
        .home-assistant-panel {
            height: min(85dvh, 52rem);
        }
    }

    .slot-kbd {
        display: none;
        flex: none;
        padding: 0.0625rem 0.375rem;
        border-radius: 0.25rem;
        background: var(--color-surface-700);
        color: var(--color-surface-300);
        font-size: 0.75rem;
        line-height: 1.25rem;
    }

    @media (min-width: 640px) {
        .slot-kbd {
            display: inline-block;
        }
    }

    .panel-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        flex: none;
    }

    .panel-scroll {
        /* Offsets of the question and the spacer are measured against it. */
        position: relative;
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        /* The page behind does not take over at the end of the list. */
        overscroll-behavior: contain;
        overflow-anchor: none;
        /* Room for the scrollbar from the start: it appearing mid-answer must
           not shift the question or the text sideways. */
        scrollbar-gutter: stable;
        display: flex;
        flex-direction: column;
        gap: 0.875rem;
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

    :global(.panel-input-icon) {
        flex: none;
        color: var(--color-surface-400);
    }

    /* Recent searches: the search overlay's empty-state list, compact. */
    .recent {
        display: flex;
        flex-direction: column;
        gap: 0.125rem;
    }

    .recent-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 0.125rem;
    }

    .continue-earlier {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        margin-bottom: 0.75rem;
        padding: 0.25rem 0.625rem;
        border-radius: 9999px;
        border: 1px solid rgb(255 255 255 / 0.08);
        background: rgb(255 255 255 / 0.03);
        color: var(--color-primary-200);
        font-size: 0.8125rem;
        transition:
            background-color 0.15s ease,
            border-color 0.15s ease;
    }
    .continue-earlier:hover {
        background: rgb(99 102 241 / 0.12);
        border-color: rgb(99 102 241 / 0.35);
    }
    .continue-earlier:focus-visible {
        outline: 2px solid rgb(129 140 248);
        outline-offset: 2px;
    }

    .recent-title {
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--color-surface-300);
    }

    .recent-clear {
        padding: 0.25rem 0.5rem;
        font-size: 0.75rem;
        color: var(--color-surface-300);
    }

    .recent-clear:hover {
        color: var(--color-surface-50);
    }

    .recent-item {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        min-width: 0;
        padding: 0.5rem 0.75rem;
        border-radius: 0.5rem;
        text-align: left;
        font-size: 0.875rem;
        color: var(--color-surface-200);
    }

    .recent-item:hover {
        background: rgb(255 255 255 / 0.05);
    }

    .recent-item:focus-visible,
    .recent-clear:focus-visible {
        outline: 2px solid var(--color-primary-400);
        outline-offset: -2px;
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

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

  Every open starts a new conversation (conversation-gap.ts): the last one is
  set aside behind "Continue earlier conversation" for a day, whether it is
  still on the page or restored from the server after a reload (text only,
  minus anything cleared with "New conversation", which stores a cutoff time
  that stays hidden). A follow-up sends at most the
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

  Search only: when the server sends `mode: 'search'` (feature off, no AI provider
  answering, age-restricted profile) the same box is the library search and nothing
  else. Nothing calls the assistant: no asking (Enter opens the first result), no
  quick answer, no question chips, no conversation history, no chips, no thread,
  no assistant name or greeting.

  Inside the modal:

  - The INPUT sits under the header while the modal is empty or searching (search
    style) and docks to the bottom once a conversation exists (after the first
    Enter or answered chip, or "Continue earlier conversation"), until it is
    cleared. On a phone it is always at the bottom, next to the keyboard (the
    sheet follows `visualViewport`). It is one node: only its flex `order`
    changes, so focus never leaves it; the move is one FLIP slide of 240 ms
    (none with `prefers-reduced-motion`).
  - The first screen shows a row of poster tiles (continue, new episodes, picks)
    above a few text chips the posters cannot say (BoxEmpty).
  - Typing over a conversation never searches: the draft is a follow-up and
    the thread stays on screen (only a new question searches while typed).
  - "New conversation" clears at once and offers Undo for six seconds in the
    header; undo restores the way "Continue earlier conversation" does.
-->
<script lang="ts">
    import { onMount, tick, untrack } from 'svelte';
    import { fade } from 'svelte/transition';
    import { page } from '$app/stores';
    import {
        addRecentSearch,
        clearRecentSearches,
        getRecentSearches,
    } from '$lib/utils/search/recent-searches';
    import * as m from '$lib/paraglide/messages.js';
    import { getLocale } from '$lib/paraglide/runtime.js';
    import type {
        AssistantDialogId,
        HomeAssistantData,
        HomeChip,
        HomeTile,
    } from '$lib/schemas/assistant-ui.js';
    import { navigateToWatch } from '$lib/stores/watch-navigation';
    import { navigateTo } from '$lib/paths';
    import { getPlayableId } from '$lib/utils/media-id-helpers';
    import { trapFocus } from '$lib/utils/focus-trap';
    import { Z } from '$lib/utils/z-index';
    import { registerSearchOverlay } from '$lib/stores/search-overlay.store';
    import type { SearchResultItem } from '$lib/api/content';
    import { transformSearchItem } from '$lib/utils/search/transformers';
    import { getItemOpenHandler } from '$lib/utils/search/item-open-handlers';
    import {
        assistantDialogHref,
        chipLabel,
    } from '$lib/components/ai-assistant/assistant-ui-text.js';
    import type { AssistantTurnOrigin } from '$lib/api/ai';
    import type { DrillEpisode, DrillSeason } from './box-drill';
    import BoxComposer from './BoxComposer.svelte';
    import BoxDrillList from './BoxDrillList.svelte';
    import BoxEmpty from './BoxEmpty.svelte';
    import { ListRowSwitcher } from './box-list-row.svelte';
    import { followListChoice } from './box-list-chip';
    import BoxHeader from './BoxHeader.svelte';
    import BoxSearch from './BoxSearch.svelte';
    import BoxSlot from './BoxSlot.svelte';
    import BoxThread from './BoxThread.svelte';
    import {
        AssistantChat,
        MAX_MESSAGE_LENGTH,
        historyCutoffKey,
    } from './assistant-chat.svelte.js';
    import { BoxSearchState, RESULTS_ID, resultOptionId } from './box-search-state.svelte.js';
    import { BoxDrill, DRILL_ID, drillOptionId } from './box-drill.svelte.js';
    import { drillKey, topLevelKey, type DrillKeyContext } from './box-drill';
    import { createCardActions } from './box-card-actions';
    import { personalise } from './box-persona';
    import { PanelScroll } from './panel-scroll.svelte.js';
    import {
        BACKDROP_IN_MS,
        BACKDROP_OUT_MS,
        PHONE_MAX_WIDTH,
        REDUCED_MS,
        COMPOSER_MOVE_MS,
        panelIn,
        panelOut,
    } from './box-motion';

    interface Props {
        data: HomeAssistantData;
    }
    let { data }: Props = $props();

    const PANEL_ID = 'home-assistant-panel';
    const SLOT_INPUT_ID = 'home-assistant-input';

    let open = $state(false);
    let draft = $state('');
    let reducedMotion = $state(false);
    let panelStyle = $state('');
    /** The slot the modal grows out of; null when it opened from elsewhere. */
    let motionSlot = $state<HTMLElement | null>(null);
    /** The sheet layout (under 640 px wide): the input stays at the bottom. */
    let phone = $state(false);
    /** Whatever had focus when the modal opened, so closing can give it back. */
    let openerEl: HTMLElement | null = null;
    /** It opened from the slot (even when the slot was off screen and nothing grew from it). */
    let openedFromSlot = false;
    /** Recent searches, the same list the old ⌘F overlay kept (still the player's and playlists' search). */
    let recentSearches = $state<string[]>([]);

    let slotEl = $state<HTMLElement | null>(null);
    let slotInputEl = $state<HTMLTextAreaElement | null>(null);
    let panelInputEl = $state<HTMLTextAreaElement | null>(null);
    let composerEl = $state<HTMLFormElement | null>(null);

    /** False: the box is the library search only and never calls the assistant. */
    const aiEnabled = $derived(data.mode !== 'search');
    const chatbotName = $derived(data.chatbotName);
    const tiles = $derived(data.tiles ?? []);
    const listRow = $derived(data.listRow ?? null);
    // The list row's pills: the day's pick is selected whenever the box opens.
    const listSwitcher = new ListRowSwitcher();
    $effect.pre(() => {
        const row = listRow;
        untrack(() => listSwitcher.reset(row));
    });
    const choiceOf = (id: string) => listRow?.choices?.find((choice) => choice.id === id);
    const shownListRow = $derived(
        listRow ? { ...listRow, id: listSwitcher.selectedId, tiles: listSwitcher.tiles } : null,
    );
    // "What's new in …?" follows the selected pill (the blend: the generic chip).
    const listChips = $derived(
        followListChoice(
            data.chips,
            listRow && listRow.choices && listRow.choices.length >= 2
                ? {
                      id: listSwitcher.selectedId,
                      name: choiceOf(listSwitcher.selectedId)?.name ?? listRow.name,
                  }
                : null,
            m.home_assistant_chip_ai_whats_new_1(),
        ),
    );

    // The user's own clock (the server does not know their zone): set after mount, so the
    // server-rendered chips stay plain and nothing mismatches. Once per page load.
    let clock = $state<Date | null>(null);
    onMount(() => {
        clock = new Date();
    });
    const personal = $derived(
        data.persona && clock
            ? personalise(
                  listChips,
                  data.persona.seed,
                  clock,
                  getLocale().startsWith('de') ? 'de' : 'en',
              )
            : null,
    );
    // Search only: no suggestion chips, whatever the data carries.
    const chips = $derived(aiEnabled ? (personal?.chips ?? listChips) : []);
    const hasRequestPermission = $derived($page.data?.user?.hasRequestPermission !== false);
    const requestsEnabled = $derived($page.data?.features?.requests === true);
    const hasLiveTv = $derived(
        $page.data?.features?.liveTV === true && ($page.data?.user?.hasLiveTvPermission ?? false),
    );

    // The conversation, the search while typing and the panel's scrolling live
    // in their own modules; this component wires them to the modal.
    const scroll = new PanelScroll({
        reducedMotion: () => reducedMotion,
        waiting: () => chat.waiting,
    });
    const chat = new AssistantChat({
        cutoffKey: () => historyCutoffKey($page.data?.user),
        hasDraft: () => draft.trim() !== '',
        isOpen: () => open,
        closePanel,
        clearDraft: () => (draft = ''),
        pinQuestion: () => scroll.pinLatestQuestion(),
        layoutChanged: () => void tick().then(scroll.updateSpacer),
        textShown: () => scroll.followText(),
        scrollToEnd: () => scroll.scrollToEnd(),
        focusInput: () => panelInputEl?.focus(),
        historyTurns: () => data.historyTurns,
    });
    const drill = new BoxDrill();
    const search = new BoxSearchState({
        isOpen: () => open,
        messageCount: () => chat.messages.length,
        waiting: () => chat.waiting,
        // Drilled into a series the search stays on the text it had, so going back
        // shows the very same list; the typed part only narrows the drill.
        draft: () => (drill.isActive ? drill.searchBase : draft),
        hasLiveTv: () => hasLiveTv,
        aiEnabled: () => aiEnabled,
    });

    const selectedCategories = $derived(new Set(search.categories));

    /** Results (or the series drill) are on screen instead of the empty state or the thread. */
    const showResults = $derived(drill.isActive || search.searching);
    /** The input is at the bottom: a conversation exists (or is being answered), or it is a phone. */
    const docked = $derived(phone || chat.messages.length > 0 || chat.waiting);

    // The input's move between the top and the bottom is one slide (FLIP): its
    // place before the change is read before the DOM updates, the difference
    // is played back as a transform after. Focus stays: it is the same node.
    let composerTopBefore: number | null = null;
    $effect.pre(() => {
        void docked;
        const el = composerEl;
        composerTopBefore = el ? el.getBoundingClientRect().top : null;
    });
    $effect(() => {
        void docked;
        const el = composerEl;
        const before = composerTopBefore;
        composerTopBefore = null;
        if (!el || before === null || reducedMotion || typeof el.animate !== 'function') return;
        const delta = before - el.getBoundingClientRect().top;
        if (Math.abs(delta) < 1) return;
        el.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
            duration: COMPOSER_MOVE_MS,
            easing: 'cubic-bezier(0.2, 0, 0, 1)',
        });
    });

    // The thread comes back scrolled where it was when the results go away.
    let threadScrollTop = 0;
    let resultsWereShown = false;
    $effect.pre(() => {
        const showing = showResults;
        untrack(() => {
            if (showing && !resultsWereShown && scroll.scrollEl) {
                threadScrollTop = scroll.scrollEl.scrollTop;
            }
        });
    });
    $effect(() => {
        const showing = showResults;
        untrack(() => {
            const el = scroll.scrollEl;
            if (el && showing && !resultsWereShown) {
                el.scrollTop = 0;
            } else if (el && !showing && resultsWereShown && chat.messages.length > 0) {
                el.scrollTop = threadScrollTop;
                void tick().then(scroll.updateSpacer);
            }
            resultsWereShown = showing;
        });
    });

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
        phone = window.innerWidth < PHONE_MAX_WIDTH;
        if (!phone) {
            panelStyle = '';
            return;
        }
        const viewport = window.visualViewport;
        panelStyle = viewport
            ? `position: fixed; top: ${Math.round(viewport.offsetTop)}px; left: 0; width: 100%; height: ${Math.round(viewport.height)}px; max-width: none; border-radius: 0; border: 0;`
            : 'position: fixed; top: 0; left: 0; width: 100%; height: 100dvh; max-width: none; border-radius: 0; border: 0;';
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
        search.chosenCategories = null;
        void search.loadOnOpen();
        const active = document.activeElement;
        openerEl = active instanceof HTMLElement && active !== document.body ? active : null;
        openedFromSlot = fromSlot;
        motionSlot = fromSlot && slotInView() ? slotEl : null;
        placePanel();
        // Every open starts a new conversation; the last one waits behind
        // "Continue earlier conversation". One still being answered stays.
        if (
            chat.messages.length > 0 &&
            !chat.waiting &&
            chat.setAsideIfQuiet(chat.messages).length === 0
        ) {
            clearConversation();
        }
        listSwitcher.reset(listRow);
        open = true;
        await tick();
        panelInputEl?.focus();
        if (aiEnabled) chat.loadHistoryOnFirstOpen();
    }

    /**
     * Closing starts the close transition (the modal stays mounted until it
     * ends); focus goes back to what opened it then, see `onPanelClosed`.
     * Focus alone never opens the modal (see the slot markup), so this cannot
     * reopen it.
     */
    function closePanel(): void {
        if (!open) return;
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

    function clearConversation(): void {
        chat.clearConversation();
        scroll.reset();
    }

    /** One click, no confirmation: the header offers Undo for a few seconds (see AssistantChat.startOver). */
    function newConversation(): void {
        chat.startOver();
        scroll.reset();
        draft = '';
        chat.announcement = m.home_assistant_cleared();
        panelInputEl?.focus();
    }

    function onPanelKeydown(event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            event.stopPropagation();
            if (drill.isActive) drillBack();
            else closePanel();
        }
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

    /** Cards and text that arrive change the turn's height: keep the room right. */
    $effect(() => {
        void chat.messages.length;
        void chat.liveBlocks.length;
        void chat.waiting;
        void tick().then(scroll.updateSpacer);
    });

    /**
     * @param origin `typed` for what the user wrote in the input; `chip` for a
     *   suggestion or follow-up button, a link's `?q=` or a retry.
     * @param options `fromSlot`: the modal grows out of the slot. `retry`: the
     *   question is already on screen (its send failed): do not add it again.
     */
    async function send(
        text: string,
        origin: AssistantTurnOrigin,
        options: { fromSlot?: boolean; retry?: boolean } = {},
    ): Promise<void> {
        const question = text.trim();
        // Search only: nothing is ever sent to the assistant.
        if (!aiEnabled) return;
        if (!question || chat.waiting || question.length > MAX_MESSAGE_LENGTH) return;
        await openPanel(options.fromSlot === true);
        await chat.ask(question, origin, options.retry === true);
    }

    /** "Try again" on the error line: the same question, as a chip turn (like a retry always was). */
    function retryLast(): void {
        const failed = chat.lastFailed;
        if (!failed || chat.waiting) return;
        void send(failed.text, 'chip', { retry: true });
    }

    /** A click on a chip: answered ones show at once, the others start a question. */
    function chooseChip(chip: HomeChip, fromSlot = false): void {
        if (!aiEnabled) return;
        if (chip.kind !== 'resolved') {
            void send(chipLabel(chip), 'chip', { fromSlot });
            return;
        }
        void (async () => {
            if (chat.waiting) return;
            await openPanel(fromSlot);
            await chat.showResolved(chip);
        })();
    }

    /** A pill of the list row. A click hands focus back to the input (typing goes on). */
    function selectListChoice(id: string, byKeyboard: boolean): void {
        void listSwitcher.select(id);
        if (!byKeyboard) panelInputEl?.focus();
    }

    /**
     * A poster tile does what the same card does in an answer: play it, request
     * it, or open its details. A list's tile is a suggestion, not a "continue":
     * it opens the details on top of the box, so closing them comes back here.
     */
    function chooseTile(tile: HomeTile): void {
        if (tile.kind === 'list') cards.open({ movie: tile.movie });
        else if (tile.movie.actionType === 'watch') cards.play({ movie: tile.movie });
        else if (tile.movie.actionType === 'request') cards.request({ movie: tile.movie });
        else cards.open({ movie: tile.movie });
    }

    /**
     * Opens the modal from outside the slot (a hero button, `/`, a link) and,
     * with a question, sends it. A question from outside is sent as a chip
     * turn: a link can carry any text, so it changes nothing without a
     * confirmation card.
     */
    export async function openAssistant(question?: string): Promise<void> {
        const text = question?.trim();
        if (text && aiEnabled) await send(text, 'chip');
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

    /** One level out of the drill; leaving it for good with an empty input puts the query back. */
    function drillBack(): void {
        const base = drill.searchBase;
        if (!drill.back(draft) && draft === '') draft = base;
    }

    function drillIntoSeries(item: SearchResultItem): void {
        drill.enterSeries(item, draft);
        panelInputEl?.focus();
    }

    function keyContext(event: KeyboardEvent): DrillKeyContext {
        const input = event.currentTarget as HTMLTextAreaElement;
        return {
            key: event.key,
            shiftKey: event.shiftKey,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            altKey: event.altKey,
            isComposing: event.isComposing,
            value: input.value,
            selectionStart: input.selectionStart ?? input.value.length,
            selectionEnd: input.selectionEnd ?? input.value.length,
        };
    }

    /** The keys of the input while drilled into a series. True when the key was used up. */
    function onDrillKeydown(event: KeyboardEvent): boolean {
        const action = drillKey(keyContext(event));
        if (!action) return false;
        const row = drill.activeRow;
        const query = drill.searchBase.trim();
        switch (action) {
            case 'up':
            case 'down':
                event.preventDefault();
                drill.move(action === 'down' ? 1 : -1);
                void tick().then(() =>
                    document
                        .getElementById(
                            drillOptionId(
                                drill.level === 'episodes' ? 'episodes' : 'seasons',
                                drill.active,
                            ),
                        )
                        ?.scrollIntoView?.({ block: 'nearest' }),
                );
                return true;
            case 'back':
                event.preventDefault();
                drillBack();
                return true;
            case 'forward':
                if (drill.level !== 'seasons' || !row) return false;
                event.preventDefault();
                drill.enterSeason(row as DrillSeason, draft);
                return true;
            case 'activate':
                // Enter never asks the assistant from in here: it picks the row.
                event.preventDefault();
                if (drill.status === 'error') drill.retry(draft);
                else if (row && drill.level === 'seasons')
                    drill.enterSeason(row as DrillSeason, draft);
                else if (row) openResult((row as DrillEpisode).item, query);
                return true;
            case 'play':
                event.preventDefault();
                if (row && drill.level === 'episodes' && (row as DrillEpisode).playable) {
                    playResult((row as DrillEpisode).item, query);
                }
                return true;
        }
    }

    function onInputKeydown(event: KeyboardEvent): void {
        if (drill.isActive) {
            if (onDrillKeydown(event)) return;
        } else {
            // Right Arrow on a picked series row, with the caret at the end: its seasons.
            const picked = search.searching
                ? search.shownResults?.[search.activeResult]
                : undefined;
            const seriesPicked =
                picked?.type === 'series' &&
                picked.availability?.isAvailable !== false &&
                search.resultsFor === search.resultsKey;
            if (topLevelKey(keyContext(event), seriesPicked) === 'enter-series' && picked) {
                event.preventDefault();
                drillIntoSeries(picked);
                return;
            }
        }
        const picked = search.handleKeydown(event, draft, {
            open: (item, query) => openResult(item, query),
            play: (item, query) => playResult(item, query),
        });
        if (picked) return;
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            submitDraft(false);
        }
    }

    /**
     * Enter or the send button. With the assistant it asks. Search only: it opens
     * the first result once the list on screen is the list for this text; before
     * that, or with no result, it does nothing (the text stays, the results keep
     * coming).
     */
    function submitDraft(fromSlot: boolean): void {
        if (aiEnabled) {
            void send(draft, 'typed', { fromSlot });
            return;
        }
        const first =
            search.searching && search.resultsFor === search.resultsKey
                ? search.shownResults?.[0]
                : undefined;
        if (first) openResult(first);
    }

    // What is typed after the query narrows the drill; an edited query ends it.
    $effect(() => {
        const text = draft;
        untrack(() => drill.syncDraft(text));
    });
    // Closing the modal drops the drill, its requests and its cached seasons.
    $effect(() => {
        if (!open) untrack(() => drill.dispose());
    });

    function useRecent(query: string): void {
        draft = query;
        panelInputEl?.focus();
    }

    /** A search tip: its text goes into the input (nothing is typed yet when the tips show). */
    function insertTip(tip: string): void {
        draft = `${tip} `;
        panelInputEl?.focus();
    }

    function clearRecent(): void {
        clearRecentSearches();
        recentSearches = [];
    }

    /** Open a search result the way the ⌘F overlay does (modal, player, album…). */
    function openResult(item: SearchResultItem, query = search.searchText): void {
        // Opening a result means the text found something: keep it, as the overlay does.
        recentSearches = addRecentSearch(query);
        const uiItem = transformSearchItem(item, query);
        closePanel();
        getItemOpenHandler(uiItem.mediaType)(uiItem, { closeSearch: closePanel });
    }

    /** An answer's "open this dialog" button: the dialog lives on its own settings page. */
    function openDialog(dialog: AssistantDialogId): void {
        closePanel();
        void navigateTo(assistantDialogHref(dialog));
    }

    /** The row's Play button: start the title in the player, as the overlay does. */
    function playResult(item: SearchResultItem, query = search.searchText): void {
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

    /**
     * The collapsed input opens the panel on a click, on typing and on Enter.
     * NOT on focus: tabbing through the page must not throw a modal dialog at
     * a keyboard or screen-reader user who is only passing by.
     */
    function onSlotKeydown(event: KeyboardEvent): void {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        if (!aiEnabled || !draft.trim()) void openPanel(true);
        else submitDraft(true);
    }

    const cards = createCardActions({
        closePanel,
        pageData: () => $page.data,
        requestsEnabled: () => requestsEnabled,
        hasRequestPermission: () => hasRequestPermission,
    });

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

    $effect(() => () => chat.dispose());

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
</script>

<svelte:window onkeydown={onWindowKeydown} />

<BoxSlot
    {chips}
    {chatbotName}
    {aiEnabled}
    placeholderLine={personal?.placeholder}
    bind:draft
    {open}
    {reducedMotion}
    maxLength={MAX_MESSAGE_LENGTH}
    inputId={SLOT_INPUT_ID}
    panelId={PANEL_ID}
    bind:slotEl
    bind:inputEl={slotInputEl}
    onopen={() => void openPanel(true)}
    onsend={() => (draft.trim() && aiEnabled ? submitDraft(true) : void openPanel(true))}
    onkeydown={onSlotKeydown}
    onchip={(chip) => chooseChip(chip, true)} />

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
            aria-label={aiEnabled
                ? m.home_assistant_panel_label({ name: chatbotName })
                : m.home_searchonly_panel_label()}
            tabindex="-1"
            use:trapFocus
            in:panelIn={{ slot: motionSlot }}
            out:panelOut={{ slot: motionSlot }}
            onoutroend={onPanelClosed}
            onkeydown={onPanelKeydown}
            data-testid="home-assistant-panel">
            <BoxHeader
                {chatbotName}
                {aiEnabled}
                bare={!docked}
                descriptions={docked && (chat.messages.length === 0 || search.searching)
                    ? {
                          on: search.fulltext,
                          loading: search.descriptionsLoading,
                          ontoggle: () => search.toggleFulltext(),
                      }
                    : undefined}
                hasMessages={chat.messages.length > 0}
                undoable={chat.undoable}
                onnew={newConversation}
                onundo={() => void chat.undoStartOver()}
                onclose={closePanel} />

            <!-- One persistent live region: "answer ready" / "taking longer" are
                 set into it, so a screen reader hears them once and the
                 streaming text itself is never re-read. -->
            <div
                class="sr-only"
                role="status"
                aria-live="polite"
                data-testid="home-assistant-announce">
                {chat.announcement}
            </div>

            <!-- Under the header; docked to the bottom by `order` once a conversation exists. -->
            <BoxComposer
                {chatbotName}
                {aiEnabled}
                bind:draft
                bind:inputEl={panelInputEl}
                maxLength={MAX_MESSAGE_LENGTH}
                conversing={chat.messages.length > 0}
                {docked}
                bind:formEl={composerEl}
                waiting={chat.waiting}
                streaming={!!chat.streamingText}
                role={showResults ? 'combobox' : undefined}
                expanded={drill.isActive
                    ? drill.rows.length > 0
                    : search.searching
                      ? (search.shownResults?.length ?? 0) > 0
                      : undefined}
                autocomplete={showResults ? 'list' : undefined}
                controls={drill.isActive ? DRILL_ID : search.searching ? RESULTS_ID : undefined}
                activedescendant={drill.isActive
                    ? drill.activeRow
                        ? drillOptionId(
                              drill.level === 'episodes' ? 'episodes' : 'seasons',
                              drill.active,
                          )
                        : undefined
                    : search.searching && search.activeResult >= 0
                      ? resultOptionId(search.activeResult)
                      : undefined}
                searching={search.searchLoading}
                fulltext={search.fulltext}
                descriptionsLoading={search.descriptionsLoading}
                ontogglefulltext={() => search.toggleFulltext()}
                onclose={closePanel}
                onkeydown={onInputKeydown}
                onsubmit={() => submitDraft(false)} />

            <div class="panel-scroll" bind:this={scroll.scrollEl}>
                {#if drill.isActive}
                    <BoxDrillList
                        {drill}
                        onback={() => {
                            drillBack();
                            panelInputEl?.focus();
                        }}
                        onseason={(season) => {
                            drill.enterSeason(season, draft);
                            panelInputEl?.focus();
                        }}
                        onopen={(item) => openResult(item, drill.searchBase.trim())}
                        onplay={(item) => playResult(item, drill.searchBase.trim())}
                        onretry={() => {
                            drill.retry(draft);
                            panelInputEl?.focus();
                        }} />
                {:else if search.searching}
                    <BoxSearch
                        query={search.searchText}
                        results={search.shownResults}
                        programs={search.programResults}
                        loading={search.searchLoading}
                        settled={search.resultsFor === search.resultsKey}
                        displayCategories={search.displayCategories}
                        {selectedCategories}
                        operators={search.operators}
                        catalogOnly={search.hasCatalogFilters}
                        hiddenEpisodes={search.grouped?.hiddenEpisodes ?? 0}
                        ontogglefilter={(key) => {
                            search.toggleCategory(key);
                            panelInputEl?.focus();
                        }}
                        onclearfilters={() => {
                            search.clearCategories();
                            panelInputEl?.focus();
                        }}
                        onepisodes={() => {
                            search.chosenCategories = ['episode'];
                            panelInputEl?.focus();
                        }}
                        quick={search.quick}
                        questions={search.questions}
                        status={search.titleStatus}
                        statusPending={search.statusPending}
                        onstatus={() => {
                            const item = search.statusItem;
                            if (!item || !search.titleStatus) return;
                            // A series: the chip's question; a movie: the title itself.
                            if (
                                aiEnabled &&
                                search.titleStatus.action === 'ask' &&
                                search.questions[0]
                            ) {
                                void send(search.questions[0], 'chip');
                            } else {
                                openResult(item);
                            }
                        }}
                        activeIndex={search.activeResult}
                        {chatbotName}
                        {aiEnabled}
                        listboxId={RESULTS_ID}
                        optionId={resultOptionId}
                        onopen={(item) => openResult(item)}
                        onplay={(item) => playResult(item)}
                        ondrill={drillIntoSeries}
                        onask={(text) => void send(text, 'chip')}
                        onthink={() => void send(search.searchText, 'typed')}
                        onmovieclick={cards.open}
                        compact={phone} />
                {:else if chat.messages.length === 0 && !chat.waiting && chat.emptyReady}
                    <BoxEmpty
                        {aiEnabled}
                        {chips}
                        {tiles}
                        listRow={shownListRow}
                        listLoading={listSwitcher.loading}
                        onselectlist={selectListChoice}
                        greeting={personal?.greeting}
                        canContinue={!!chat.earlier}
                        {recentSearches}
                        oncontinue={() => void chat.continueEarlier()}
                        onchip={(chip) => chooseChip(chip)}
                        ontile={chooseTile}
                        onrecent={useRecent}
                        onclearrecent={clearRecent}
                        ontip={draft.trim() === '' ? insertTip : undefined} />
                {/if}

                {#if aiEnabled}
                    <!-- The drill list replaces the thread (it keeps its place); `display: contents` otherwise. -->
                    <div class="thread-wrap" hidden={showResults && chat.messages.length > 0}>
                        <BoxThread
                            {chat}
                            {hasRequestPermission}
                            spacerHeight={scroll.spacerHeight}
                            bind:spacerEl={scroll.spacerEl}
                            onfollowup={(text) => void send(text, 'chip')}
                            onplay={cards.play}
                            onrequest={cards.request}
                            onmovieclick={cards.open}
                            onopendialog={openDialog}
                            onnavigate={() => closePanel()}
                            onstop={() => chat.stopWaiting()}
                            onretry={retryLast}
                            {chips}
                            onchip={(chip) => chooseChip(chip)} />
                    </div>
                {/if}
            </div>
        </div>
    </div>
{/if}

<style>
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
       rounded corners and surface. Under 640px placePanel() makes it a sheet.
       On big screens it grows (only upward: up to 1280px wide nothing changes):
       wider at 1440px and 1920px, and taller where the screen is tall. */
    .home-assistant-panel {
        --panel-width: 48rem;
        --panel-height-pct: 85;
        --panel-height-max: 52rem;
        /* The title row (BoxComposer) pulls this back to reach the panel's edges. */
        --panel-pad: 1rem;
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        width: 100%;
        max-width: var(--panel-width);
        height: min(calc(var(--panel-height-pct) * 1vh), var(--panel-height-max));
        padding: var(--panel-pad);
        border-radius: 1rem;
        border: 1px solid rgb(var(--color-surface-600-rgb) / 0.5);
        background: var(--color-surface-900);
        box-shadow: 0 25px 50px -12px rgb(0 0 0 / 0.5);
        outline: none;
    }

    @supports (height: 1dvh) {
        .home-assistant-panel {
            height: min(calc(var(--panel-height-pct) * 1dvh), var(--panel-height-max));
        }
    }

    @media (min-width: 1440px) {
        .home-assistant-panel {
            --panel-width: 56rem;
        }
    }

    @media (min-width: 1440px) and (min-height: 900px) {
        .home-assistant-panel {
            --panel-height-pct: 88;
            --panel-height-max: 62rem;
        }
    }

    @media (min-width: 1920px) {
        .home-assistant-panel {
            --panel-width: 68rem;
            --panel-pad: 1.25rem;
        }
    }

    @media (min-width: 1920px) and (min-height: 1100px) {
        .home-assistant-panel {
            --panel-height-pct: 90;
            --panel-height-max: 72rem;
        }
    }

    .thread-wrap {
        display: contents;
    }

    .thread-wrap[hidden] {
        display: none;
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
</style>

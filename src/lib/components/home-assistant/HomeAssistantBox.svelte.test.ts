// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/**
 * The homepage assistant box.
 *
 * happy-dom has no layout, so "opening does not move the page" is asserted
 * structurally: the slot is the same node with the same fixed-height class and
 * the same markup before and after, and the panel is rendered in a separate
 * fixed layer under <body>, never inside the slot. The pixel check belongs to
 * a browser run.
 *
 * Example titles are invented.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantStreamHandlers, AssistantStreamPayload } from '$lib/api/ai';
import type { HomeAssistantData } from '$lib/schemas/assistant-ui.js';

const { pageStore } = vi.hoisted(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { writable } = require('svelte/store') as typeof import('svelte/store');
    return {
        pageStore: writable({
            url: new URL('http://localhost/'),
            params: {},
            data: {
                user: { userId: 'u-1', username: 'alice', hasRequestPermission: true },
                features: {},
            },
        }),
    };
});
const goto = vi.fn();
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$app/stores', () => ({ page: pageStore }));
vi.mock('$app/navigation', () => ({ goto: (...a: unknown[]) => goto(...a) }));
const navigateToWatch = vi.fn();
vi.mock('$lib/stores/watch-navigation', () => ({
    navigateToWatch: (...a: unknown[]) => navigateToWatch(...a),
}));
vi.mock('$lib/utils/modal-utils', () => ({
    openMediaModal: vi.fn(),
    handleRequestAction: vi.fn(),
}));

interface Sent {
    payload: AssistantStreamPayload;
    handlers: AssistantStreamHandlers;
    signal: AbortSignal | undefined;
    finish: () => void;
    /** The request itself fails (no response at all). */
    fail: (error: Error) => void;
}
const sent: Sent[] = [];
const confirmAssistantAction = vi.fn();
const getAssistantHistory = vi.fn();
const sendAssistantMessage = vi.fn();
const getHomeListRow = vi.fn();
vi.mock('$lib/api/ai', async (importOriginal) => {
    const actual = await importOriginal<typeof import('$lib/api/ai')>();
    return {
        ...actual,
        sendAssistantMessageStream: (
            payload: AssistantStreamPayload,
            handlers: AssistantStreamHandlers,
            signal?: AbortSignal,
        ) =>
            new Promise<void>((resolve, reject) =>
                sent.push({ payload, handlers, signal, finish: resolve, fail: reject }),
            ),
        getAssistantHistory: (...a: unknown[]) => getAssistantHistory(...a),
        getHomeListRow: (...a: unknown[]) => getHomeListRow(...a),
        sendAssistantMessage: (...a: unknown[]) => sendAssistantMessage(...a),
        confirmAssistantAction: (id: string) => confirmAssistantAction(id),
        cancelAssistantAction: vi.fn(async () => ({ data: { cancelled: true } })),
    };
});

const searchLibrary = vi.fn();
const getSeriesSeasons = vi.fn();
const getSeriesEpisodes = vi.fn();
const getAvailableCategories = vi.fn();
vi.mock('$lib/api/content', () => ({
    search: (...a: unknown[]) => searchLibrary(...a),
    getSeriesSeasons: (...a: unknown[]) => getSeriesSeasons(...a),
    getSeriesEpisodes: (...a: unknown[]) => getSeriesEpisodes(...a),
    getAvailableCategories: (...a: unknown[]) => getAvailableCategories(...a),
}));
const getSearchPreference = vi.fn();
const updateSearchPreference = vi.fn();
vi.mock('$lib/api/user', () => ({
    getSearchPreference: (...a: unknown[]) => getSearchPreference(...a),
    updateSearchPreference: (...a: unknown[]) => updateSearchPreference(...a),
}));
vi.mock('$lib/api/episode-numbers', () => ({
    searchEpisodeNumbers: vi.fn(async () => ({ data: { items: [] }, error: null })),
}));
vi.mock('$lib/api/livetv-playback', () => ({
    searchPrograms: vi.fn(async () => ({ data: null, error: 'off' })),
    groupProgramAirings: () => [],
}));
const openHandler = vi.fn();
vi.mock('$lib/utils/search/item-open-handlers', () => ({
    getItemOpenHandler: () => openHandler,
}));

import HomeAssistantBox from './HomeAssistantBox.svelte';
import { resetAvailableCategoriesCache } from '$lib/utils/search/searchable-categories';

function result(title: string, type = 'series', extra: Record<string, unknown> = {}) {
    return { id: title, type, ids: {}, title, images: {}, ...extra };
}

const data: HomeAssistantData = {
    chatbotName: 'Lumi',
    chips: [
        { kind: 'history', template: 'continue', title: 'The Long Harbour' },
        { kind: 'ai', text: 'A short film tonight' },
        { kind: 'fixed', key: 'surprise_me' },
    ],
};
const done = (response: string, extra: Record<string, unknown> = {}) => ({
    response,
    recommendedMovies: [],
    rateLimit: { remaining: 1, limit: 1, isAdmin: false },
    ...extra,
});

/** The history cutoff key of the test user (per user, see cutoffKey in the component). */
const CUTOFF_KEY = 'assistant:historyCutoff:u-1';

const slot = () => screen.getByTestId('home-assistant-slot');
const layer = () => screen.queryByTestId('home-assistant-layer');
const slotInput = () => slot().querySelector('textarea')!;

async function answer(index: number, response: string, extra: Record<string, unknown> = {}) {
    sent[index].handlers.onDone?.(done(response, extra) as never);
    sent[index].finish();
    await waitFor(() => expect(screen.queryByTestId('home-assistant-waiting')).toBeNull());
}

beforeEach(() => {
    sent.length = 0;
    localStorage.clear();
    getAssistantHistory.mockReset().mockResolvedValue({ data: { messages: [] }, error: null });
    sendAssistantMessage.mockReset();
    openHandler.mockReset();
    searchLibrary.mockReset().mockResolvedValue({ data: { items: [] }, error: null });
    getSeriesSeasons.mockReset();
    getSeriesEpisodes.mockReset();
    // Everything on offer: the chips of the box follow this answer.
    resetAvailableCategoriesCache();
    getAvailableCategories.mockReset().mockResolvedValue({
        data: {
            book: false,
            manga: false,
            comic: false,
            audiobook: true,
            anfragen: true,
            tvchannel: false,
            music: true,
        },
        error: null,
    });
    getSearchPreference.mockReset().mockResolvedValue({ data: { fulltextSearch: false } });
    updateSearchPreference.mockReset().mockResolvedValue({ data: { fulltextSearch: false } });
    goto.mockReset();
    navigateToWatch.mockReset();
    confirmAssistantAction.mockReset().mockResolvedValue({
        data: { ok: true, code: 'requested', message: 'Requested.' },
    });
});
afterEach(cleanup);

describe('collapsed slot', () => {
    it('shows a labelled input and the chips in one row, and no panel', () => {
        render(HomeAssistantBox, { data });
        expect(screen.getByLabelText('Ask Lumi')).toBe(slotInput());
        const chips = [...slot().querySelectorAll('.slot-chip')].map((c) => c.textContent?.trim());
        expect(chips).toEqual(['Continue The Long Harbour', 'A short film tonight', 'Surprise me']);
        expect(slot().querySelector('.slot-chips')).not.toBeNull();
        expect(layer()).toBeNull();
        expect(sent).toHaveLength(0);
    });
});

describe('opening', () => {
    it('renders the panel in a fixed layer under body and leaves the slot as it was', async () => {
        const { container } = render(HomeAssistantBox, { data });
        const slotNode = slot();
        const before = {
            className: slotNode.className,
            index: [...container.children].indexOf(slotNode),
            siblings: container.children.length,
            chipRow: slotNode.querySelector('.slot-chips')!.outerHTML,
        };

        await fireEvent.click(slotInput());
        await waitFor(() => expect(layer()).not.toBeNull());

        // The panel is not part of the slot, nor of the box's place in the page.
        expect(slot()).toBe(slotNode);
        expect(slotNode.contains(layer())).toBe(false);
        expect(container.contains(layer())).toBe(false);
        expect(layer()!.parentElement).toBe(document.body);
        // The slot kept its class (the fixed height), its position and its content.
        expect(slotNode.className).toBe(before.className);
        expect(slotNode.classList.contains('home-assistant-slot')).toBe(true);
        expect([...container.children].indexOf(slotNode)).toBe(before.index);
        expect(container.children.length).toBe(before.siblings);
        expect(slotNode.querySelector('.slot-chips')!.outerHTML).toBe(before.chipRow);

        const panel = screen.getByRole('dialog', { name: 'Chat with Lumi' });
        expect(panel.getAttribute('aria-modal')).toBe('true');
        expect(slot().querySelector('[aria-expanded]')!.getAttribute('aria-expanded')).toBe('true');
        // No model call just for opening.
        expect(sent).toHaveLength(0);
    });

    it('repeats the chips inside the empty panel, since the panel covers the slot', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await waitFor(() => expect(layer()).not.toBeNull());
        const panelChips = screen.getByTestId('home-assistant-panel-chips');
        expect(screen.getByRole('dialog').contains(panelChips)).toBe(true);
        const labels = [...panelChips.querySelectorAll('button')].map((c) => c.textContent?.trim());
        expect(labels).toEqual([
            'Continue The Long Harbour',
            'A short film tonight',
            'Surprise me',
        ]);

        await fireEvent.click(panelChips.querySelector('button:last-child')!);
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0].payload).toMatchObject({ message: 'Surprise me', origin: 'chip' });
        // Once a question is asked, the empty-state chips go away.
        await waitFor(() => expect(screen.queryByTestId('home-assistant-panel-chips')).toBeNull());
    });

    it('closes on Escape, on the close button and on the backdrop', async () => {
        render(HomeAssistantBox, { data });
        for (const close of [
            () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }),
            () => fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[1]),
            () => fireEvent.click(layer()!.querySelector('.home-assistant-backdrop')!),
        ]) {
            await fireEvent.click(slotInput());
            await waitFor(() => expect(layer()).not.toBeNull());
            await close();
            await waitFor(() => expect(layer()).toBeNull());
        }
        expect(slot().querySelector('[aria-expanded]')!.getAttribute('aria-expanded')).toBe(
            'false',
        );
    });

    it('counts as an overlay while open, so the mobile sidebar toggle hides under it', async () => {
        const { searchOverlayOpen } = await import('$lib/stores/search-overlay.store');
        const { get } = await import('svelte/store');
        render(HomeAssistantBox, { data });
        expect(get(searchOverlayOpen)).toBe(false);
        await fireEvent.click(slotInput());
        await waitFor(() => expect(layer()).not.toBeNull());
        expect(get(searchOverlayOpen)).toBe(true);
        await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await waitFor(() => expect(get(searchOverlayOpen)).toBe(false));
    });

    it('does not open on focus alone: tabbing past it must not raise a dialog', async () => {
        render(HomeAssistantBox, { data });
        slotInput().focus();
        await fireEvent.focus(slotInput());
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(layer()).toBeNull();
        expect(document.activeElement).toBe(slotInput());
    });

    it('opens on Enter in the empty input, and on typing', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.keyDown(slotInput(), { key: 'Enter' });
        await waitFor(() => expect(layer()).not.toBeNull());
        expect(sent).toHaveLength(0);
        await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await waitFor(() => expect(layer()).toBeNull());

        await fireEvent.input(slotInput(), { target: { value: 'D' } });
        await waitFor(() => expect(layer()).not.toBeNull());
    });

    it('returns focus to the slot input on close and stays closed', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await waitFor(() => expect(layer()).not.toBeNull());
        await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await waitFor(() => expect(layer()).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(slotInput()));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(layer()).toBeNull();
    });

    it('keeps focus in the open panel when a child transition ends (outroend bubbles)', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const panel = await screen.findByTestId('home-assistant-panel');
        const panelInput = panel.querySelector('textarea') as HTMLTextAreaElement;
        await waitFor(() => expect(document.activeElement).toBe(panelInput));
        const chip = panel.querySelector('button:not([aria-label])') ?? panelInput;
        chip.dispatchEvent(new Event('outroend', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(document.activeElement).toBe(panelInput);
        expect(layer()).not.toBeNull();
    });

    it('sizes the phone sheet by the visual viewport, so the keyboard cannot cover the input', async () => {
        const original = { width: window.innerWidth, viewport: window.visualViewport };
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
        Object.defineProperty(window, 'visualViewport', {
            configurable: true,
            value: {
                height: 420,
                offsetTop: 0,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            },
        });
        try {
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            const panel = await screen.findByTestId('home-assistant-panel');
            expect(panel.getAttribute('style')).toContain('height: 420px');
            expect(panel.getAttribute('style')).not.toContain('100vh');
        } finally {
            Object.defineProperty(window, 'innerWidth', {
                configurable: true,
                value: original.width,
            });
            Object.defineProperty(window, 'visualViewport', {
                configurable: true,
                value: original.viewport,
            });
        }
    });
});

describe('asking', () => {
    it('sends a chip as a fresh question for a UI client and shows "Thinking…" until something arrives', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));

        // A chip is not typed text: the server then asks before any change.
        expect(sent[0].payload).toEqual({
            message: 'Surprise me',
            history: [],
            ui: true,
            origin: 'chip',
            surface: 'home',
        });
        const waiting = await screen.findByTestId('home-assistant-waiting');
        expect(waiting.textContent).toContain('Thinking…');

        // A tool runs: the line names it. Then the answer arrives in one piece.
        sent[0].handlers.onStatus?.({ phase: 'tool', round: 1, tool: 'search_media' });
        await waitFor(() => expect(waiting.textContent).toContain('Searching your library…'));
        sent[0].handlers.onText?.('Here is one for tonight.');
        await waitFor(() => expect(waiting.textContent).toContain('Here is one for tonight.'));
        await answer(0, 'Here is one for tonight.');
        expect(screen.getByRole('dialog').textContent).toContain('Here is one for tonight.');
    });

    it('sends follow-ups with the panel’s own turns, at most the last six', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        await answer(0, 'Answer 0');

        for (let i = 1; i <= 4; i++) {
            const input = screen.getByRole('dialog').querySelector('textarea')!;
            await fireEvent.input(input, { target: { value: `Question ${i}` } });
            await fireEvent.keyDown(input, { key: 'Enter' });
            await waitFor(() => expect(sent).toHaveLength(i + 1));
            await answer(i, `Answer ${i}`);
        }
        // Typed in the panel's input.
        expect(sent[4].payload.origin).toBe('typed');
        const last = sent[4].payload.history!;
        expect(last).toHaveLength(6);
        expect(last[5]).toEqual({ role: 'assistant', content: 'Answer 3' });
        expect(last[0]).toEqual({ role: 'user', content: 'Question 1' });
    });

    it('starts fresh when the modal is closed and opened again; Continue brings the earlier answer back', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        await answer(0, 'An earlier answer');
        await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await waitFor(() => expect(layer()).toBeNull());

        await fireEvent.click(slotInput());
        await waitFor(() => expect(layer()).not.toBeNull());
        // The reopened modal is empty; the earlier answer waits behind the button.
        expect(screen.getByRole('dialog').textContent).not.toContain('An earlier answer');
        await fireEvent.click(await screen.findByTestId('home-assistant-continue-earlier'));
        expect(screen.getByRole('dialog').textContent).toContain('An earlier answer');
        expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();
        // A follow-up carries it as history.
        const input = screen.getByRole('dialog').querySelector('textarea')!;
        await fireEvent.input(input, { target: { value: 'And another?' } });
        await fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].payload.history).toEqual([
            { role: 'user', content: 'Surprise me' },
            { role: 'assistant', content: 'An earlier answer' },
        ]);
    });

    it('shows an error line, not a thrown page, when the request fails', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        sent[0].handlers.onError?.({ message: 'boom', status: 500 });
        sent[0].finish();
        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toContain('That did not work');
        expect(alert.textContent).not.toContain('boom');
    });
});

describe('UI blocks', () => {
    async function ask() {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
    }

    it('renders a pending action as a card and runs it only on the Confirm click', async () => {
        await ask();
        sent[0].handlers.onUi?.({
            type: 'pending_action',
            id: 'action-1',
            kind: 'create_request',
            summary: 'Request Dawn (2024)',
            display: { titles: ['Dawn (2024)'] },
            expiresAt: Date.now() + 300_000,
        });
        await answer(0, 'Please confirm on the card.');
        // Rendering the card, and the model saying "confirm", ran nothing.
        expect(confirmAssistantAction).not.toHaveBeenCalled();

        const card = screen.getByTestId('assistant-action-card');
        expect(card.textContent).toContain('Request Dawn (2024)');
        await fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
        await waitFor(() => expect(card.textContent).toContain('Requested.'));
        expect(confirmAssistantAction).toHaveBeenCalledTimes(1);
        expect(confirmAssistantAction).toHaveBeenCalledWith('action-1');
        // The button is gone: it cannot be confirmed twice.
        expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    });

    it('shows how many titles a bulk action covers and lists every one of them', async () => {
        await ask();
        const titles = Array.from({ length: 16 }, (_, i) => `Film ${i + 1}`);
        sent[0].handlers.onUi?.({
            type: 'pending_action',
            id: 'action-2',
            kind: 'watchlist',
            summary: 's',
            display: { titles, op: 'remove' },
            expiresAt: Date.now() + 300_000,
        });
        await answer(0, 'x');
        const items = screen.getByTestId('assistant-action-items');
        expect(items.querySelector('summary')!.textContent).toContain('16 titles');
        const listed = [...items.querySelectorAll('li')].map((li) => li.textContent?.trim());
        expect(listed).toEqual(titles);
    });

    it('offers an expired action no button', async () => {
        await ask();
        sent[0].handlers.onUi?.({
            type: 'pending_action',
            id: 'action-1',
            kind: 'create_request',
            summary: 's',
            display: { titles: ['Dawn'] },
            expiresAt: Date.now() - 1,
        });
        await answer(0, 'x');
        expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
        expect(screen.getByTestId('assistant-action-card').textContent).toContain('expired');
    });

    it('opens the player by itself only for an "auto" play to the player', async () => {
        await ask();
        sent[0].handlers.onUi?.({
            type: 'client_action',
            action: 'play',
            href: '/watch/11111111-1111-4111-8111-111111111111',
            title: 'Paper Lantern',
            auto: true,
        });
        // Through the watch navigation helper, which remembers where to return to.
        await waitFor(() => expect(navigateToWatch).toHaveBeenCalledTimes(1));
        expect(navigateToWatch).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111');
        expect(goto).not.toHaveBeenCalled();
    });

    it('never follows a play link that is not a player link, and shows a button for a non-auto one', async () => {
        await ask();
        sent[0].handlers.onUi?.({
            type: 'client_action',
            action: 'play',
            href: '/admin/settings',
            title: 'Evil',
            auto: true,
        });
        sent[0].handlers.onUi?.({
            type: 'client_action',
            action: 'play',
            href: '/watch/22222222-2222-4222-8222-222222222222',
            title: 'Glass Orchard',
            auto: false,
        });
        await answer(0, 'x');
        expect(goto).not.toHaveBeenCalled();
        expect(navigateToWatch).not.toHaveBeenCalled();
        const links = screen.getAllByTestId('assistant-client-action');
        expect(links).toHaveLength(1);
        expect(links[0].textContent).toContain('Play Glass Orchard');
    });

    it('opens the Jellyfin dialog from the answer: closes the box and goes to the deep link', async () => {
        await ask();
        sent[0].handlers.onUi?.({
            type: 'client_action',
            action: 'open_dialog',
            dialog: 'jellyfin_connect',
        });
        await answer(0, 'x');
        const button = screen.getByTestId('assistant-open-dialog');
        expect(button.textContent?.trim()).toBe('Set up a Jellyfin app');
        await fireEvent.click(button);
        await waitFor(() => expect(goto).toHaveBeenCalledTimes(1));
        expect(String(goto.mock.calls[0][0])).toContain('/settings/connections?connect=jellyfin');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('closes the box when a page button is clicked', async () => {
        await ask();
        sent[0].handlers.onUi?.({ type: 'client_action', action: 'navigate', href: '/' });
        await answer(0, 'x');
        await fireEvent.click(screen.getByTestId('assistant-client-action'));
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('sends a follow-up chip as the next question', async () => {
        await ask();
        sent[0].handlers.onUi?.({ type: 'followups', chips: ['Something shorter?'] });
        await answer(0, 'x');
        await fireEvent.click(screen.getByRole('button', { name: 'Something shorter?' }));
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].payload.message).toBe('Something shorter?');
        expect(sent[1].payload.origin).toBe('chip');
    });

    it('offers the homepage chips again under a settled answer without follow-ups, minus what was asked', async () => {
        await ask();
        expect(screen.queryByTestId('home-assistant-thread-chips')).toBeNull();
        await answer(0, 'x');
        const row = await screen.findByTestId('home-assistant-thread-chips');
        const labels = [...row.querySelectorAll('button')].map((b) => b.textContent?.trim());
        // "Surprise me" was the question; the other two are offered again.
        expect(labels).not.toContain('Surprise me');
        expect(labels).toContain('A short film tonight');
        expect(labels).toHaveLength(2);
        await fireEvent.click(row.querySelector('button')!);
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].payload.origin).toBe('chip');
        // While the next answer is on its way the row is gone.
        expect(screen.queryByTestId('home-assistant-thread-chips')).toBeNull();
    });

    it('does not repeat the opening chips under an answer that has its own follow-ups', async () => {
        await ask();
        sent[0].handlers.onUi?.({ type: 'followups', chips: ['A short film tonight'] });
        await answer(0, 'x');
        expect(screen.queryByTestId('home-assistant-thread-chips')).toBeNull();
        expect(
            within(screen.getByRole('dialog')).getByRole('button', {
                name: 'A short film tonight',
            }),
        ).toBeTruthy();
    });
});

describe('answered chips', () => {
    const SERIES_ID = '33333333-3333-4333-8333-333333333333';
    const EPISODE_ID = '44444444-4444-4444-8444-444444444444';
    const resolvedData: HomeAssistantData = {
        chatbotName: 'Lumi',
        chips: [
            {
                kind: 'resolved',
                text: 'Continue The Long Harbour · S5E10',
                answer: 'You are at S5E10 “The Lighthouse Bet”.',
                ui: [
                    {
                        type: 'cards',
                        layout: 'list',
                        items: [
                            {
                                externalIds: { internal: SERIES_ID },
                                title: 'The Long Harbour S05E10: The Lighthouse Bet',
                                mediaType: 'series',
                                overview: '',
                                genres: [],
                                isAvailable: true,
                                canRequest: false,
                                actionUrl: `/watch/${EPISODE_ID}`,
                                actionType: 'watch',
                            },
                        ],
                    },
                ],
            },
            { kind: 'fixed', key: 'surprise_me' },
        ],
    };

    it('shows the question, the answer and the card at once, without any request', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        render(HomeAssistantBox, { data: resolvedData });
        await fireEvent.click(
            screen.getByRole('button', { name: 'Continue The Long Harbour · S5E10' }),
        );

        const dialog = await screen.findByRole('dialog');
        await waitFor(() =>
            expect(dialog.textContent).toContain('You are at S5E10 “The Lighthouse Bet”.'),
        );
        expect(dialog.textContent).toContain('Continue The Long Harbour · S5E10');
        expect(screen.getByTestId('assistant-card-group').textContent).toContain(
            'The Long Harbour S05E10: The Lighthouse Bet',
        );
        // No model round, no waiting line, no call to /api/assistant.
        expect(sent).toHaveLength(0);
        expect(screen.queryByTestId('home-assistant-waiting')).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
    });

    it('plays the episode of the card, not the series', async () => {
        render(HomeAssistantBox, { data: resolvedData });
        await fireEvent.click(
            screen.getByRole('button', { name: 'Continue The Long Harbour · S5E10' }),
        );
        const card = await screen.findByTestId('assistant-card-group');
        await fireEvent.click(card.querySelector('button.variant-filled-primary')!);
        expect(navigateToWatch).toHaveBeenCalledTimes(1);
        expect(navigateToWatch).toHaveBeenCalledWith(EPISODE_ID);
    });

    it('carries both turns into a follow-up question', async () => {
        render(HomeAssistantBox, { data: resolvedData });
        await fireEvent.click(
            screen.getByRole('button', { name: 'Continue The Long Harbour · S5E10' }),
        );
        const input = (await screen.findByRole('dialog')).querySelector('textarea')!;
        await fireEvent.input(input, { target: { value: 'How many are left?' } });
        await fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0].payload.message).toBe('How many are left?');
        expect(sent[0].payload.history).toEqual([
            { role: 'user', content: 'Continue The Long Harbour · S5E10' },
            { role: 'assistant', content: 'You are at S5E10 “The Lighthouse Bet”.' },
        ]);
    });

    it('still asks the model for the other chips', async () => {
        render(HomeAssistantBox, { data: resolvedData });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0].payload.origin).toBe('chip');
    });
});

describe('"what is out this week" chip', () => {
    const EPISODE_ID = '66666666-6666-4666-8666-666666666666';
    const weekData: HomeAssistantData = {
        chatbotName: 'Lumi',
        chips: [
            {
                kind: 'resolved',
                text: "What's out this week?",
                answer: 'This week: 2 new episodes from your series.',
                ui: [
                    {
                        type: 'releases',
                        items: [
                            {
                                series: 'Glass Orchard',
                                episode: 'S2E9',
                                title: 'The Last Pear',
                                day: 'today',
                                date: '2026-12-16',
                                href: `/watch/${EPISODE_ID}`,
                            },
                            {
                                series: 'The Long Harbour',
                                episode: 'S6E2',
                                day: 'Friday',
                                date: '2026-12-18',
                            },
                        ],
                    },
                ],
            },
            { kind: 'fixed', key: 'surprise_me' },
        ],
    };

    it('lists the episodes at once, without any request to the assistant', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        render(HomeAssistantBox, { data: weekData });
        await fireEvent.click(screen.getByRole('button', { name: "What's out this week?" }));

        const dialog = await screen.findByRole('dialog');
        await waitFor(() =>
            expect(dialog.textContent).toContain('This week: 2 new episodes from your series.'),
        );
        const items = screen.getAllByTestId('assistant-release-item');
        expect(items).toHaveLength(2);
        expect(items[0].textContent).toContain('Glass Orchard');
        expect(items[0].textContent).toContain('S2E9');
        expect(items[0].textContent).toContain('The Last Pear');
        expect(items[0].textContent).toContain('today');
        expect(items[1].textContent).toContain('The Long Harbour');
        expect(items[1].textContent).toContain('Friday');
        // No placeholder title is invented for the second one.
        expect(items[1].textContent).not.toMatch(/Episode \d/);

        // Play only for the episode that is in the library.
        const play = screen.getAllByTestId('assistant-release-play');
        expect(play).toHaveLength(1);
        expect(play[0].getAttribute('href')).toContain(`/watch/${EPISODE_ID}`);

        expect(sent).toHaveLength(0);
        expect(screen.queryByTestId('home-assistant-waiting')).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
    });
});

describe('opening and closing motion', () => {
    /**
     * happy-dom finishes every animation at once, so a close would look
     * instant. Hold the timed ones (duration > 0) until the test lets go.
     */
    function holdAnimations() {
        type Fake = { onfinish: (() => void) | null; cancel: () => void; effect: unknown };
        const held: Fake[] = [];
        const spy = vi
            .spyOn(Element.prototype, 'animate')
            .mockImplementation((_keyframes, options) => {
                const fake: Fake = { onfinish: null, cancel: () => {}, effect: {} };
                const duration = typeof options === 'number' ? options : (options?.duration ?? 0);
                if (Number(duration) > 0) held.push(fake);
                else queueMicrotask(() => fake.onfinish?.());
                return fake as unknown as Animation;
            });
        return {
            held,
            restore: () => spy.mockRestore(),
            async release() {
                // Finishing one animation can start the next (delay, then main).
                for (let round = 0; round < 5; round++) {
                    const batch = held.splice(0);
                    for (const fake of batch) fake.onfinish?.();
                    await new Promise((resolve) => setTimeout(resolve, 0));
                }
            },
        };
    }

    it('keeps the panel mounted while it closes, then removes it, and focus returns to the slot', async () => {
        const hold = holdAnimations();
        try {
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            await waitFor(() => expect(layer()).not.toBeNull());
            await hold.release();

            await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
            await new Promise((resolve) => setTimeout(resolve, 20));
            // The close transition is still running: the layer is still in the DOM.
            expect(hold.held.length).toBeGreaterThan(0);
            expect(layer()).not.toBeNull();
            expect(slot().querySelector('[aria-expanded]')!.getAttribute('aria-expanded')).toBe(
                'false',
            );
            await hold.release();
            await waitFor(() => expect(layer()).toBeNull());
            await waitFor(() => expect(document.activeElement).toBe(slotInput()));
        } finally {
            hold.restore();
        }
    });

    it('gives the empty panel chips a capped stagger index', async () => {
        const many: HomeAssistantData = {
            chatbotName: 'Lumi',
            chips: Array.from({ length: 8 }, (_, i) => ({
                kind: 'ai' as const,
                text: `Idea ${i}`,
            })),
        };
        render(HomeAssistantBox, { data: many });
        await fireEvent.click(slotInput());
        const chips = (await screen.findByTestId('home-assistant-panel-chips')).querySelectorAll(
            'button',
        );
        const staggers = [...chips].map((c) => c.getAttribute('style'));
        expect(staggers[0]).toContain('--stagger: 0');
        expect(staggers[5]).toContain('--stagger: 5');
        expect(staggers[7]).toContain('--stagger: 5');
    });
});

describe('rotating placeholder', () => {
    const overlays = () => screen.queryAllByTestId('home-assistant-placeholder');
    const texts = () => overlays().map((o) => o.textContent?.trim());

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('cycles through the chip texts every 4 s, keeps the real placeholder, and stops on focus', async () => {
        vi.useFakeTimers();
        render(HomeAssistantBox, { data });
        await vi.advanceTimersByTimeAsync(0);

        expect(texts()).toEqual(['Ask: Continue The Long Harbour']);
        expect(overlays()[0].getAttribute('aria-hidden')).toBe('true');
        // The static placeholder stays for assistive technology.
        expect(slotInput().getAttribute('placeholder')).toBe('Search or ask…');

        await vi.advanceTimersByTimeAsync(4000);
        expect(texts()).toContain('Ask: A short film tonight');
        await vi.advanceTimersByTimeAsync(4000);
        expect(texts()).toContain('Ask: Surprise me');

        // Focus: the overlay goes away and the index no longer moves.
        slotInput().focus();
        await fireEvent.focus(slotInput());
        await vi.advanceTimersByTimeAsync(0);
        expect(overlays()).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(12_000);
        await fireEvent.blur(slotInput());
        await vi.advanceTimersByTimeAsync(0);
        expect(texts()).toContain('Ask: Surprise me');
    });

    it('pauses while hovered', async () => {
        vi.useFakeTimers();
        render(HomeAssistantBox, { data });
        await vi.advanceTimersByTimeAsync(0);
        await fireEvent.mouseEnter(slotInput());
        await vi.advanceTimersByTimeAsync(12_000);
        expect(texts()).toEqual(['Ask: Continue The Long Harbour']);
        await fireEvent.mouseLeave(slotInput());
        await vi.advanceTimersByTimeAsync(4000);
        expect(texts()).toContain('Ask: A short film tonight');
    });

    it('does not rotate with fewer than two chips', async () => {
        vi.useFakeTimers();
        render(HomeAssistantBox, { data: { ...data, chips: [data.chips[1]] } });
        await vi.advanceTimersByTimeAsync(8000);
        expect(overlays()).toHaveLength(0);
    });

    it('does not rotate with reduced motion, and keeps the static placeholder visible', async () => {
        vi.useFakeTimers();
        vi.stubGlobal(
            'matchMedia',
            vi.fn((query: string) => ({
                matches: query.includes('prefers-reduced-motion'),
                media: query,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            })),
        );
        render(HomeAssistantBox, { data });
        await vi.advanceTimersByTimeAsync(8000);
        expect(overlays()).toHaveLength(0);
        expect(slotInput().classList.contains('placeholder-hidden')).toBe(false);
    });
});

describe('personality', () => {
    const overlays = () => screen.queryAllByTestId('home-assistant-placeholder');
    const personal: HomeAssistantData = {
        ...data,
        persona: { seed: 7 },
        chips: [
            {
                kind: 'resolved',
                text: 'Continue The Long Harbour · S3E4',
                answer: 'You are at S3E4.',
                ui: [],
                proposal: { title: 'The Long Harbour', episode: 'S3E4' },
            },
            { kind: 'fixed', key: 'what_to_watch' },
            { kind: 'fixed', key: 'surprise_me' },
        ],
    };

    afterEach(() => {
        vi.useRealTimers();
    });

    it('opens the rotation with a time-aware line, then the chips', async () => {
        vi.useFakeTimers();
        // Friday 2026-12-18, 21:30 local.
        vi.setSystemTime(new Date(2026, 11, 18, 21, 30));
        render(HomeAssistantBox, { data: personal });
        await vi.advanceTimersByTimeAsync(0);
        const first = overlays()[0].textContent?.trim() ?? '';
        expect(first).not.toMatch(/^Ask:/);
        expect(first.length).toBeGreaterThan(5);
        // The real placeholder stays for assistive technology.
        expect(slotInput().getAttribute('placeholder')).toBe('Search or ask…');
        await vi.advanceTimersByTimeAsync(4000);
        expect(overlays()[0].textContent).toMatch(/^Ask: /);
    });

    it('rewords the continue chip and the "what should we watch" chip, and still answers without a model', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 18, 21, 30));
        render(HomeAssistantBox, { data: personal });
        await vi.advanceTimersByTimeAsync(0);
        const labels = [...slot().querySelectorAll('.slot-chip')].map((c) => c.textContent?.trim());
        expect(labels).toHaveLength(3);
        expect(labels[0]).toMatch(/The Long Harbour/);
        expect(labels[0]).toMatch(/S3E4$/);
        expect(labels[1]).toBe('Friday movie night: suggest a film');
        expect(labels[2]).toBe('Surprise me');
        vi.useRealTimers();
        const chip = [...slot().querySelectorAll('.slot-chip')][0] as HTMLElement;
        await fireEvent.click(chip);
        expect(await screen.findByText('You are at S3E4.')).toBeTruthy();
        expect(sent).toHaveLength(0);
    });

    it('greets in the empty panel', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 2, 4, 8, 15));
        render(HomeAssistantBox, { data: personal });
        await vi.advanceTimersByTimeAsync(0);
        vi.useRealTimers();
        await fireEvent.click(slotInput());
        const greeting = await screen.findByTestId('home-assistant-greeting');
        expect(greeting.textContent?.trim().length).toBeGreaterThan(5);
        expect(screen.getByText('Ask a question, or pick a suggestion below.')).toBeTruthy();
    });

    it('stays plain without the persona seed', async () => {
        vi.useFakeTimers();
        render(HomeAssistantBox, { data });
        await vi.advanceTimersByTimeAsync(0);
        expect(overlays()[0].textContent?.trim()).toBe('Ask: Continue The Long Harbour');
        vi.useRealTimers();
        await fireEvent.click(slotInput());
        await screen.findByTestId('home-assistant-panel');
        expect(screen.queryByTestId('home-assistant-greeting')).toBeNull();
    });
});

describe('visible search process', () => {
    async function ask() {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        return screen.findByTestId('home-assistant-waiting');
    }

    it('lists finished tool steps as checked items and clears them when text arrives', async () => {
        const waiting = await ask();
        expect(screen.getByTestId('home-assistant-running-light')).not.toBeNull();
        expect(screen.queryByTestId('home-assistant-steps')).toBeNull();

        sent[0].handlers.onStatus?.({ phase: 'tool', round: 1, tool: 'tv_guide' });
        await waitFor(() =>
            expect(screen.getByTestId('home-assistant-step').textContent).toContain(
                "Checking what's on TV…",
            ),
        );
        sent[0].handlers.onStatus?.({ phase: 'tool', round: 1, tool: 'search_media' });
        await waitFor(() =>
            expect(screen.getByTestId('home-assistant-step').textContent).toContain(
                'Searching your library…',
            ),
        );
        const steps = screen.getByTestId('home-assistant-steps');
        expect(steps.textContent?.replace(/\s+/g, ' ').trim()).toBe("Checking what's on TV ✓");

        sent[0].handlers.onText?.('Found it.');
        await waitFor(() => expect(waiting.textContent).toContain('Found it.'));
        expect(screen.queryByTestId('home-assistant-steps')).toBeNull();
        expect(screen.queryByTestId('home-assistant-step')).toBeNull();
        // The running light stops as soon as the answer text arrives.
        expect(screen.queryByTestId('home-assistant-running-light')).toBeNull();
        await answer(0, 'Found it.');
    });

    it('shows cards under the status row without waiting for the text', async () => {
        const waiting = await ask();
        sent[0].handlers.onUi?.({
            type: 'pending_action',
            id: 'action-2',
            kind: 'create_request',
            summary: 'Request Dawn (2024)',
            display: { titles: ['Dawn (2024)'] },
            expiresAt: Date.now() + 300_000,
        });
        const live = await screen.findByTestId('home-assistant-live-blocks');
        // Under the status (and later the text): arriving cards never move the
        // line being read.
        expect(
            waiting.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(live.textContent).toContain('Request Dawn (2024)');
        await answer(0, 'Please confirm.');
    });
});

describe('streaming answer', () => {
    async function ask() {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        return screen.findByTestId('home-assistant-waiting');
    }

    it('turns a title into a link the moment its reference is complete', async () => {
        const waiting = await ask();
        sent[0].handlers.onText?.('Tonight try [Harbour Ni');
        await waitFor(() => expect(waiting.textContent).toContain('Tonight try Harbour Ni'));
        expect(waiting.textContent).not.toContain('[');
        expect(waiting.querySelector('a')).toBeNull();

        sent[0].handlers.onText?.('ght](ref:11:movie) and more');
        await waitFor(() => expect(waiting.querySelector('a[data-ref="11:movie"]')).not.toBeNull());
        expect(waiting.textContent).not.toContain('ref:');
        await answer(0, 'Tonight try [Harbour Night](ref:11:movie) and more');
        expect(
            screen.getByTestId('box-answer').querySelector('a[data-ref="11:movie"]'),
        ).not.toBeNull();
    });

    it('keeps cards that arrive while the text streams under the text', async () => {
        const waiting = await ask();
        sent[0].handlers.onText?.('Two picks for tonight.');
        sent[0].handlers.onUi?.({
            type: 'pending_action',
            id: 'action-3',
            kind: 'create_request',
            summary: 'Request Dawn (2024)',
            display: { titles: ['Dawn (2024)'] },
            expiresAt: Date.now() + 300_000,
        });
        const live = await screen.findByTestId('home-assistant-live-blocks');
        const text = waiting.querySelector('[data-streaming-answer]') as HTMLElement;
        expect(text.textContent).toContain('Two picks for tonight.');
        expect(text.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        await answer(0, 'Two picks for tonight.');
    });
});

describe('recent searches', () => {
    it('shows the searches the overlay keeps and puts one into the input', async () => {
        localStorage.setItem(
            'lumastra:recent-searches:v1',
            JSON.stringify(['Harbour Night', 'Quiet Pines']),
        );
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const recent = await screen.findByTestId('home-assistant-recent');
        expect(recent.textContent).toContain('Harbour Night');
        await fireEvent.click(screen.getByRole('button', { name: 'Quiet Pines' }));
        const panel = screen.getByTestId('home-assistant-panel');
        expect((panel.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Quiet Pines');
        localStorage.removeItem('lumastra:recent-searches:v1');
    });
});

describe('search while typing', () => {
    async function typeInPanel(text: string) {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const panel = await screen.findByTestId('home-assistant-panel');
        const input = panel.querySelector('textarea') as HTMLTextAreaElement;
        await fireEvent.input(input, { target: { value: text } });
        return input;
    }

    it('shows library results for the text, with no model call', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [result('The Long Harbour'), result('Harbour Lights', 'movie')] },
            error: null,
        });
        await typeInPanel('The Long Harbour');
        const list = await screen.findByTestId('home-assistant-results');
        expect([...list.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual([
            expect.stringContaining('The Long Harbour'),
            expect.stringContaining('Harbour Lights'),
        ]);
        expect(searchLibrary).toHaveBeenCalledWith(
            'The Long Harbour',
            expect.objectContaining({ limit: 16, types: undefined }),
        );
        expect(sent).toHaveLength(0);
    });

    it('offers questions about the top result and sends a clicked one as a chip', async () => {
        searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
        await typeInPanel('Quillon');
        const group = await screen.findByTestId('home-assistant-questions');
        const first = group.querySelector('button') as HTMLButtonElement;
        expect(first.textContent).toContain('Quillon');
        await fireEvent.click(first);
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0].payload).toMatchObject({ origin: 'chip', surface: 'home' });
    });

    it('lists titles the library lacks under their own heading, after the ones it has', async () => {
        searchLibrary.mockResolvedValue({
            data: {
                items: [
                    result('Quillon Lost', 'movie', { availability: { isAvailable: false } }),
                    result('Quillon', 'movie', {
                        availability: { isAvailable: true, hasFile: true },
                    }),
                ],
            },
            error: null,
        });
        const input = await typeInPanel('Quillon');
        const missing = await screen.findByTestId('home-assistant-results-missing');
        expect(missing.textContent).toContain('Not in your library');
        expect(missing.textContent).toContain('Quillon Lost');
        const options = screen.getAllByRole('option');
        expect(options.map((option) => option.textContent)).toEqual([
            expect.stringContaining('Quillon'),
            expect.stringContaining('Quillon Lost'),
        ]);
        expect(options[0].textContent).not.toContain('Quillon Lost');
        await fireEvent.keyDown(input, { key: 'ArrowDown' });
        await fireEvent.keyDown(input, { key: 'ArrowDown' });
        expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id);
        await fireEvent.keyDown(input, { key: 'Enter' });
        expect(openHandler).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Quillon Lost' }),
            expect.anything(),
        );
    });

    it('picks a result with the arrow keys and opens it with Enter', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [result('Quillon'), result('Quillon Two', 'movie')] },
            error: null,
        });
        const input = await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        await fireEvent.keyDown(input, { key: 'ArrowDown' });
        await fireEvent.keyDown(input, { key: 'ArrowDown' });
        expect(input.getAttribute('aria-activedescendant')).toBe('home-assistant-results-1');
        await fireEvent.keyDown(input, { key: 'Enter' });
        expect(openHandler).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Quillon Two' }),
            expect.anything(),
        );
        expect(sent).toHaveLength(0);
    });

    it('asks the full assistant on Enter when no result is picked', async () => {
        searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
        const input = await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        await fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0].payload).toMatchObject({ message: 'Quillon', surface: 'home' });
    });

    describe('on fake timers', () => {
        /** Like typeInPanel, with the clock under the test's control. */
        async function typeFake(text: string) {
            vi.useFakeTimers();
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            await vi.advanceTimersByTimeAsync(0);
            const panel = screen.getByTestId('home-assistant-panel');
            const input = panel.querySelector('textarea') as HTMLTextAreaElement;
            await fireEvent.input(input, { target: { value: text } });
            return input;
        }
        afterEach(() => vi.useRealTimers());

        it('does not start the quick answer for a title the results show', async () => {
            searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
            await typeFake('Quillon');
            await vi.advanceTimersByTimeAsync(300);
            expect(screen.getByTestId('home-assistant-results')).toBeTruthy();
            await vi.advanceTimersByTimeAsync(1200);
            expect(sent).toHaveLength(0);
            expect(screen.queryByTestId('home-assistant-quick')).toBeNull();
        });

        it('turns the quick answer off after the assistant refuses (daily limit)', async () => {
            const input = await typeFake('wann läuft Quillon');
            await vi.advanceTimersByTimeAsync(1100);
            expect(sent).toHaveLength(1);
            sent[0].handlers.onError?.({ message: 'limit', status: 429 });
            sent[0].finish();
            await fireEvent.input(input, { target: { value: 'wann läuft Harbour' } });
            await vi.advanceTimersByTimeAsync(3000);
            expect(sent).toHaveLength(1);
            expect(screen.queryByTestId('home-assistant-quick')).toBeNull();
        });

        it('does not take a failed search for a missing title', async () => {
            searchLibrary.mockRejectedValue(new Error('down'));
            await typeFake('Quillon');
            await vi.advanceTimersByTimeAsync(1300);
            expect(sent).toHaveLength(0);
            expect(screen.queryByTestId('home-assistant-no-results')).toBeNull();
        });

        it('tries the quick answer once per text, even when it failed', async () => {
            await typeFake('wann läuft Quillon');
            await vi.advanceTimersByTimeAsync(1100);
            expect(sent).toHaveLength(1);
            sent[0].handlers.onError?.({ message: 'boom', status: 500 });
            sent[0].finish();
            await vi.advanceTimersByTimeAsync(1300);
            expect(sent).toHaveLength(1);
        });

        it('drops a quick answer that is still loading when the text changes', async () => {
            const input = await typeFake('wann läuft Quillon');
            await vi.advanceTimersByTimeAsync(1100);
            expect(sent).toHaveLength(1);
            sent[0].handlers.onText?.('Heute ');
            await vi.advanceTimersByTimeAsync(0);
            expect(screen.getByTestId('home-assistant-quick')).toBeTruthy();

            await fireEvent.input(input, { target: { value: 'wann läuft Harbour' } });
            await vi.advanceTimersByTimeAsync(0);
            // The first stream was aborted; its late answer must not appear.
            expect(sent[0].signal?.aborted).toBe(true);
            sent[0].handlers.onDone?.(done('Heute um 20:15.') as never);
            sent[0].finish();
            await vi.advanceTimersByTimeAsync(0);
            expect(screen.queryByText('Heute um 20:15.')).toBeNull();
            expect(screen.queryByTestId('home-assistant-quick')).toBeNull();
        });

        it('does not stay "loading" when the quick stream closes without an answer', async () => {
            await typeFake('wann läuft Quillon');
            await vi.advanceTimersByTimeAsync(1100);
            expect(sent).toHaveLength(1);
            expect(screen.getByTestId('home-assistant-quick').getAttribute('aria-busy')).toBe(
                'true',
            );
            // Closed with no done and no error.
            sent[0].finish();
            await vi.advanceTimersByTimeAsync(0);
            expect(screen.queryByTestId('home-assistant-quick')).toBeNull();
        });

        it('announces the finished quick answer through a persistent live region', async () => {
            await typeFake('wann läuft Quillon');
            const live = screen.getByTestId('home-assistant-quick-live');
            expect(live.textContent?.trim()).toBe('');
            await vi.advanceTimersByTimeAsync(1100);
            sent[0].handlers.onText?.('Heute um');
            await vi.advanceTimersByTimeAsync(0);
            expect(live.textContent?.trim()).toBe('');
            sent[0].handlers.onDone?.(done('Heute um 20:15.') as never);
            sent[0].finish();
            await vi.advanceTimersByTimeAsync(0);
            // The same element, now holding the answer.
            expect(screen.getByTestId('home-assistant-quick-live')).toBe(live);
            expect(live.textContent?.trim()).toBe('Heute um 20:15.');
        });
    });

    it('starts a read-only quick answer after a pause for a question, and shows it', async () => {
        await typeInPanel('wann läuft Quillon');
        await waitFor(() => expect(sent).toHaveLength(1), { timeout: 2500 });
        expect(sent[0].payload).toMatchObject({
            message: 'wann läuft Quillon',
            surface: 'home_quick',
            ui: false,
        });
        sent[0].handlers.onDone?.(done('Heute um 20:15.') as never);
        sent[0].finish();
        const quick = await screen.findByTestId('home-assistant-quick');
        expect(quick.textContent).toContain('Heute um 20:15.');
        // "Think it through" asks the full assistant with the same text.
        await fireEvent.click(screen.getByTestId('home-assistant-think'));
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].payload).toMatchObject({ message: 'wann läuft Quillon', surface: 'home' });
    });

    it('is a follow-up, not a search, once a conversation has started', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.input(slotInput(), { target: { value: 'first question' } });
        await fireEvent.keyDown(slotInput(), { key: 'Enter' });
        await waitFor(() => expect(sent).toHaveLength(1));
        await answer(0, 'An answer.');
        searchLibrary.mockClear();
        const panel = screen.getByTestId('home-assistant-panel');
        const input = panel.querySelector('textarea') as HTMLTextAreaElement;
        await fireEvent.input(input, { target: { value: 'and what about the second one then' } });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(searchLibrary).not.toHaveBeenCalled();
        expect(screen.queryByTestId('home-assistant-search')).toBeNull();
    });

    it('keeps Enter as "ask" when the mouse rests on a result', async () => {
        searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
        const input = await typeInPanel('Quillon');
        const list = await screen.findByTestId('home-assistant-results');
        await fireEvent.mouseEnter(list.querySelector('[role="option"]')!);
        await fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(openHandler).not.toHaveBeenCalled();
    });

    it('narrows to one kind with a filter, and keeps the text', async () => {
        searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
        const input = await typeInPanel('Quillon');
        const filters = await screen.findByTestId('home-assistant-filters');
        const episodes = [...filters.querySelectorAll('button')].find(
            (b) => b.textContent?.trim() === 'Episodes',
        )!;
        await fireEvent.click(episodes);
        await waitFor(() =>
            expect(searchLibrary).toHaveBeenLastCalledWith(
                'Quillon',
                expect.objectContaining({ types: 'episode', limit: 20 }),
            ),
        );
        expect(episodes.getAttribute('aria-pressed')).toBe('true');
        expect(input.value).toBe('Quillon');
    });

    it('picks the filter from the text ("Folge 3" → episodes)', async () => {
        await typeInPanel('Quillon Folge 3');
        await waitFor(() =>
            expect(searchLibrary).toHaveBeenLastCalledWith(
                'Quillon',
                expect.objectContaining({ types: 'episode', limit: 50 }),
            ),
        );
    });

    it('shows at most two episodes per series under All, and links the rest', async () => {
        const episode = (n: number) =>
            result(`Quillon ${n}`, 'episode', {
                context: { series: { id: 's1', title: 'Quillon' } },
            });
        searchLibrary.mockResolvedValue({
            data: { items: [result('Quillon'), episode(1), episode(2), episode(3), episode(4)] },
            error: null,
        });
        await typeInPanel('Quillon');
        const list = await screen.findByTestId('home-assistant-results');
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(3);
        const more = screen.getByTestId('home-assistant-more-episodes');
        expect(more.textContent).toContain('2');
        await fireEvent.click(more);
        await waitFor(() =>
            expect(searchLibrary).toHaveBeenLastCalledWith(
                'Quillon',
                expect.objectContaining({ types: 'episode' }),
            ),
        );
    });
});

describe('search: title input, multi-select filters, hints, descriptions', () => {
    async function openPanel() {
        const view = render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const panel = await screen.findByTestId('home-assistant-panel');
        const input = panel.querySelector('textarea') as HTMLTextAreaElement;
        return { ...view, panel, input };
    }
    async function typeText(input: HTMLTextAreaElement, text: string) {
        await fireEvent.input(input, { target: { value: text } });
        return screen.findByTestId('home-assistant-filters');
    }
    const chip = (filters: HTMLElement, label: string) =>
        [...filters.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
    const lastOptions = () =>
        searchLibrary.mock.calls[searchLibrary.mock.calls.length - 1][1] as Record<string, unknown>;

    describe('the input is the title', () => {
        it('sits in the header row with the descriptions toggle and the close button', async () => {
            const { panel, input } = await openPanel();
            const row = input.closest('form')!;
            expect(row.classList.contains('title')).toBe(true);
            expect(row.contains(within(panel).getByTestId('search-descriptions-toggle'))).toBe(
                true,
            );
            expect(row.contains(within(panel).getByRole('button', { name: 'Close' }))).toBe(true);
            // One close button, not one in the row and one in a header.
            expect(within(panel).getAllByRole('button', { name: 'Close' })).toHaveLength(1);
        });

        it('hands the toggle and the close button to the header once a conversation docks the input', async () => {
            const { panel, input } = await openPanel();
            await fireEvent.input(input, { target: { value: 'first question' } });
            await fireEvent.keyDown(input, { key: 'Enter' });
            await waitFor(() => expect(sent).toHaveLength(1));
            await answer(0, 'An answer.');
            expect(input.closest('form')!.classList.contains('title')).toBe(false);
            expect(within(panel).getAllByRole('button', { name: 'Close' })).toHaveLength(1);
            expect(within(panel).getByRole('button', { name: 'New conversation' })).toBeTruthy();
        });

        it('keeps the same input node when it moves, so focus stays', async () => {
            const { input } = await openPanel();
            input.focus();
            await fireEvent.input(input, { target: { value: 'first question' } });
            await fireEvent.keyDown(input, { key: 'Enter' });
            await waitFor(() => expect(sent).toHaveLength(1));
            expect(document.activeElement).toBe(input);
        });
    });

    describe('filters combine like the old search', () => {
        it('offers every category the old search offered, including audiobooks and requests', async () => {
            const { input } = await openPanel();
            const filters = await typeText(input, 'Quillon');
            await waitFor(() =>
                expect(
                    [...filters.querySelectorAll('button')].map((b) => b.textContent?.trim()),
                ).toEqual(
                    expect.arrayContaining([
                        'All',
                        'Movies',
                        'Series',
                        'Episodes',
                        'Audiobooks',
                        'Music',
                        'Requests',
                    ]),
                ),
            );
            // Not offered by this install: books, manga, comics, channels.
            const labels = [...filters.querySelectorAll('button')].map((b) =>
                b.textContent?.trim(),
            );
            expect(labels).not.toContain('Books');
            expect(labels).not.toContain('TV Channels');
        });

        it('searches several categories at once, and All clears them', async () => {
            const { input } = await openPanel();
            const filters = await typeText(input, 'Quillon');
            await fireEvent.click(chip(filters, 'Movies'));
            await fireEvent.click(chip(filters, 'Series'));
            await waitFor(() =>
                expect(searchLibrary).toHaveBeenLastCalledWith(
                    'Quillon',
                    expect.objectContaining({ types: 'movie,series' }),
                ),
            );
            expect(chip(filters, 'Movies').getAttribute('aria-pressed')).toBe('true');
            expect(chip(filters, 'Series').getAttribute('aria-pressed')).toBe('true');
            expect(chip(filters, 'Episodes').getAttribute('aria-pressed')).toBe('false');
            expect(chip(filters, 'All').getAttribute('aria-pressed')).toBe('false');
            // A pressed chip toggles off again.
            await fireEvent.click(chip(filters, 'Movies'));
            await waitFor(() => expect(lastOptions().types).toBe('series'));
            await fireEvent.click(chip(filters, 'All'));
            await waitFor(() => expect(lastOptions().types).toBeUndefined());
            expect(chip(filters, 'All').getAttribute('aria-pressed')).toBe('true');
            expect(input.value).toBe('Quillon');
        });

        it('searches audiobooks and requests as the old search did', async () => {
            const { input } = await openPanel();
            const filters = await typeText(input, 'Quillon');
            await fireEvent.click(chip(filters, 'Audiobooks'));
            await waitFor(() => expect(lastOptions().types).toBe('audiobook'));
            await fireEvent.click(chip(filters, 'Requests'));
            await waitFor(() => expect(lastOptions().types).toBe('audiobook,anfragen'));
            await fireEvent.click(chip(filters, 'Audiobooks'));
            await waitFor(() => expect(lastOptions().types).toBe('anfragen'));
        });

        it('shows a request and an audiobook row that open like any result', async () => {
            searchLibrary.mockResolvedValue({
                data: {
                    items: [
                        result('Quillon Tales', 'audiobook'),
                        result('Quillon Returns', 'request', { requestMediaType: 'movie' }),
                    ],
                },
                error: null,
            });
            const { input } = await openPanel();
            await typeText(input, 'Quillon');
            const rows = await screen.findAllByRole('option');
            expect(rows.map((row) => row.textContent)).toEqual([
                expect.stringContaining('Audiobooks'),
                expect.stringContaining('Requests'),
            ]);
            await fireEvent.click(rows[1]);
            expect(openHandler).toHaveBeenCalledTimes(1);
        });

        it('leaves the audiobook and request chips out where the install has none', async () => {
            getAvailableCategories.mockResolvedValue({
                data: {
                    book: false,
                    manga: false,
                    comic: false,
                    audiobook: false,
                    anfragen: false,
                    tvchannel: false,
                    music: false,
                },
                error: null,
            });
            const { input } = await openPanel();
            const filters = await typeText(input, 'Quillon');
            await waitFor(() => expect(chip(filters, 'Audiobooks')).toBeUndefined());
            expect(chip(filters, 'Requests')).toBeUndefined();
            expect(chip(filters, 'Movies')).toBeTruthy();
        });

        it('adds a picked chip to the one the text asked for ("Folge 3" → episodes)', async () => {
            const { input } = await openPanel();
            const filters = await typeText(input, 'Quillon Folge 3');
            await waitFor(() => expect(lastOptions().types).toBe('episode'));
            expect(chip(filters, 'Episodes').getAttribute('aria-pressed')).toBe('true');
            await fireEvent.click(chip(filters, 'Movies'));
            await waitFor(() => expect(lastOptions().types).toBe('episode,movie'));
        });

        it('sends year, rating and genre operators to the search and limits it to movies and series', async () => {
            const { input } = await openPanel();
            await typeText(input, 'quillon year:2020-2024 rating:>8 genre:action -horror');
            await waitFor(() =>
                expect(searchLibrary).toHaveBeenLastCalledWith(
                    'quillon',
                    expect.objectContaining({
                        types: 'movie,series',
                        operators: expect.objectContaining({
                            yearMin: 2020,
                            yearMax: 2024,
                            ratingMin: 8,
                            genres: ['action'],
                            exclude: ['horror'],
                        }),
                    }),
                ),
            );
            expect(screen.getByTestId('home-assistant-catalog-scope')).toBeTruthy();
        });
    });

    describe('search tips', () => {
        it('shows the tips before anything is typed, without a fold', async () => {
            await openPanel();
            const hints = screen.getByTestId('home-assistant-hints');
            expect([...hints.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
                'S3E7',
                'year:2020-2024',
                'rating:>8',
                'genre:action',
                '-horror',
            ]);
            expect(hints.closest('details')).toBeNull();
        });

        it('puts a clicked tip into the input and hides the tips', async () => {
            const { input } = await openPanel();
            await fireEvent.click(
                within(screen.getByTestId('home-assistant-hints')).getByRole('button', {
                    name: 'year:2020-2024',
                }),
            );
            expect(input.value).toBe('year:2020-2024 ');
            expect(document.activeElement).toBe(input);
            expect(screen.queryByTestId('home-assistant-hints')).toBeNull();
        });

        it('hides the tips once typing starts and brings them back when the input is empty', async () => {
            const { input } = await openPanel();
            await fireEvent.input(input, { target: { value: 'q' } });
            expect(screen.queryByTestId('home-assistant-hints')).toBeNull();
            await fireEvent.input(input, { target: { value: '' } });
            expect(screen.getByTestId('home-assistant-hints')).toBeTruthy();
        });
    });

    describe('descriptions (full-text)', () => {
        const matching = () =>
            result('Harbour Lights', 'movie', {
                overview: 'A keeper counts the amber lanterns of the old harbour every night.',
                reason: { kind: 'overview' },
            });
        const bySearch = () =>
            searchLibrary.mockImplementation(
                async (_q: string, options: { fulltext?: boolean }) => ({
                    data: {
                        items: options.fulltext ? [matching()] : [result('Amber Coast', 'movie')],
                    },
                    error: null,
                }),
            );

        it('does not search descriptions until the toggle is on', async () => {
            bySearch();
            const { input } = await openPanel();
            await typeText(input, 'amber');
            await screen.findAllByRole('option');
            expect(
                searchLibrary.mock.calls.every(([, o]) => !(o as { fulltext?: boolean }).fulltext),
            ).toBe(true);
            expect(screen.queryByTestId('home-assistant-result-snippet')).toBeNull();
        });

        it('sends the full-text flag when toggled, saves the choice, and marks the matched words', async () => {
            bySearch();
            const { input } = await openPanel();
            await typeText(input, 'amber');
            await screen.findAllByRole('option');
            const toggle = screen.getByTestId('search-descriptions-toggle');
            expect(toggle.getAttribute('aria-pressed')).toBe('false');
            await fireEvent.click(toggle);
            expect(toggle.getAttribute('aria-pressed')).toBe('true');
            await waitFor(() =>
                expect(searchLibrary).toHaveBeenCalledWith(
                    'amber',
                    expect.objectContaining({ fulltext: true }),
                ),
            );
            expect(updateSearchPreference).toHaveBeenCalledWith({ fulltextSearch: true });
            const snippet = await screen.findByTestId('home-assistant-result-snippet');
            expect(snippet.textContent).toContain('amber lanterns');
            const marks = [...snippet.querySelectorAll('mark')].map((mark) => mark.textContent);
            expect(marks).toEqual(['amber']);
            // The title match stays first; the description match follows it.
            const rows = screen.getAllByRole('option');
            expect(rows[0].textContent).toContain('Amber Coast');
            expect(rows[1].textContent).toContain('Harbour Lights');
        });

        it('starts from the "Full-text search by default" setting', async () => {
            getSearchPreference.mockResolvedValue({ data: { fulltextSearch: true } });
            bySearch();
            const { input } = await openPanel();
            await waitFor(() =>
                expect(
                    screen.getByTestId('search-descriptions-toggle').getAttribute('aria-pressed'),
                ).toBe('true'),
            );
            await typeText(input, 'amber');
            await waitFor(() =>
                expect(searchLibrary).toHaveBeenCalledWith(
                    'amber',
                    expect.objectContaining({ fulltext: true }),
                ),
            );
            expect(await screen.findByTestId('home-assistant-result-snippet')).toBeTruthy();
        });

        it('escapes markup in a description', async () => {
            searchLibrary.mockImplementation(
                async (_q: string, options: { fulltext?: boolean }) => ({
                    data: {
                        items: options.fulltext
                            ? [
                                  result('Harbour Lights', 'movie', {
                                      overview: 'amber <img src=x onerror=alert(1)> glow',
                                      reason: { kind: 'overview' },
                                  }),
                              ]
                            : [],
                    },
                    error: null,
                }),
            );
            getSearchPreference.mockResolvedValue({ data: { fulltextSearch: true } });
            const { input } = await openPanel();
            await typeText(input, 'amber');
            const snippet = await screen.findByTestId('home-assistant-result-snippet');
            expect(snippet.querySelector('img')).toBeNull();
            expect(snippet.textContent).toContain('<img');
        });
    });

    describe('opening in search mode', () => {
        it('openSearch() puts the cursor in the input', async () => {
            const { component } = render(HomeAssistantBox, { data });
            await component.openSearch();
            const panel = await screen.findByTestId('home-assistant-panel');
            await waitFor(() =>
                expect(document.activeElement).toBe(panel.querySelector('textarea')),
            );
        });

        it('has no "All results" button any more', async () => {
            searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
            const { input } = await openPanel();
            await typeText(input, 'Quillon');
            await screen.findAllByRole('option');
            expect(screen.queryByTestId('home-assistant-all')).toBeNull();
            expect(screen.queryByText('All results')).toBeNull();
        });
    });
});

describe('search as the one door', () => {
    const talk = async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.input(slotInput(), { target: { value: 'first question' } });
        await fireEvent.keyDown(slotInput(), { key: 'Enter' });
        await waitFor(() => expect(sent).toHaveLength(1));
        await answer(0, 'An answer.');
        const panel = screen.getByTestId('home-assistant-panel');
        return panel.querySelector('textarea') as HTMLTextAreaElement;
    };
    const rows = () => [
        ...screen.getByTestId('home-assistant-results').querySelectorAll('[role="option"]'),
    ];
    const threadHidden = () =>
        screen.getByRole('dialog').querySelector('.thread-wrap')!.hasAttribute('hidden');
    const dune = () => ({
        data: { items: [result('Dune', 'movie'), result('Dune Two', 'movie')] },
        error: null,
    });

    it('says "Search or ask…" in the slot and in the modal', async () => {
        render(HomeAssistantBox, { data });
        expect(slotInput().getAttribute('placeholder')).toBe('Search or ask…');
        await fireEvent.click(slotInput());
        const panel = await screen.findByTestId('home-assistant-panel');
        expect(panel.querySelector('textarea')!.getAttribute('placeholder')).toBe('Search or ask…');
    });

    it('shows rich rows with the type, the year and a Play button that starts the title', async () => {
        searchLibrary.mockResolvedValue({
            data: {
                items: [
                    result('Quillon', 'movie', {
                        catalogId: '0b6f2f0e-1f61-4a53-9d3a-0c5d0f2a1b11',
                        year: 2021,
                        availability: { isAvailable: true, hasFile: true },
                    }),
                ],
            },
            error: null,
        });
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const panel = await screen.findByTestId('home-assistant-panel');
        await fireEvent.input(panel.querySelector('textarea')!, { target: { value: 'Quillon' } });
        const option = (await screen.findAllByRole('option'))[0];
        expect(option.textContent).toContain('2021');
        expect(option.textContent).toContain('Movie');
        await fireEvent.click(within(option).getByTestId('home-assistant-result-play'));
        expect(navigateToWatch).toHaveBeenCalledWith('0b6f2f0e-1f61-4a53-9d3a-0c5d0f2a1b11');
        expect(openHandler).not.toHaveBeenCalled();
    });

    it('replaces the thread with the results while a lookup is typed, and brings the thread back when it is emptied', async () => {
        const input = await talk();
        expect(threadHidden()).toBe(false);
        searchLibrary.mockResolvedValue(dune());
        await fireEvent.input(input, { target: { value: 'dune' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        expect(threadHidden()).toBe(true);
        // One list in the panel's one scroll area: no strip with a scroll box of its own.
        expect(screen.queryByTestId('home-assistant-strip')).toBeNull();
        const scroller = screen.getByRole('dialog').querySelector('.panel-scroll')!;
        expect(scroller.contains(screen.getByTestId('home-assistant-search'))).toBe(true);
        expect(searchLibrary).toHaveBeenCalledWith('dune', expect.anything());

        await fireEvent.input(input, { target: { value: '' } });
        await waitFor(() => expect(screen.queryByTestId('home-assistant-search')).toBeNull());
        expect(threadHidden()).toBe(false);
        expect(screen.getByRole('dialog').textContent).toContain('An answer.');
    });

    it('brings the thread back scrolled where it was', async () => {
        const input = await talk();
        const scroller = screen.getByRole('dialog').querySelector('.panel-scroll') as HTMLElement;
        scroller.scrollTop = 140;
        searchLibrary.mockResolvedValue(dune());
        await fireEvent.input(input, { target: { value: 'dune' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        expect(scroller.scrollTop).toBe(0);
        await fireEvent.input(input, { target: { value: '' } });
        await waitFor(() => expect(threadHidden()).toBe(false));
        await waitFor(() => expect(scroller.scrollTop).toBe(140));
    });

    it('does not search a sentence or a question during a conversation', async () => {
        const input = await talk();
        searchLibrary.mockClear();
        await fireEvent.input(input, { target: { value: 'why is that one so long?' } });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(searchLibrary).not.toHaveBeenCalled();
        expect(screen.queryByTestId('home-assistant-search')).toBeNull();
        expect(threadHidden()).toBe(false);
    });

    it('picks a row with the arrows and opens it with Enter, over a conversation too', async () => {
        const input = await talk();
        searchLibrary.mockResolvedValue(dune());
        await fireEvent.input(input, { target: { value: 'dune' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        expect(input.getAttribute('role')).toBe('combobox');
        expect(input.getAttribute('aria-controls')).toBe('home-assistant-results');
        await fireEvent.keyDown(input, { key: 'ArrowDown' });
        await fireEvent.keyDown(input, { key: 'ArrowDown' });
        expect(input.getAttribute('aria-activedescendant')).toBe('home-assistant-results-1');
        await fireEvent.keyDown(input, { key: 'Enter' });
        expect(openHandler).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Dune Two' }),
            expect.anything(),
        );
        expect(sent).toHaveLength(1);
    });

    it('Enter without a picked row sends the text as a follow-up, and the thread is back', async () => {
        const input = await talk();
        searchLibrary.mockResolvedValue(dune());
        await fireEvent.input(input, { target: { value: 'dune' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        await fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].payload).toMatchObject({ message: 'dune' });
        await waitFor(() => expect(threadHidden()).toBe(false));
        expect(screen.queryByTestId('home-assistant-search')).toBeNull();
    });

    it('asks no quick answer over a conversation, however long the draft rests', async () => {
        const input = await talk();
        searchLibrary.mockResolvedValue(dune());
        await fireEvent.input(input, { target: { value: 'dune' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        await new Promise((resolve) => setTimeout(resolve, 1500));
        expect(sent).toHaveLength(1);
        expect(screen.queryByTestId('home-assistant-quick')).toBeNull();
    });

    it('Escape sends the results away and brings the thread back (the modal stays); typing on shows them again', async () => {
        const input = await talk();
        searchLibrary.mockResolvedValue(dune());
        await fireEvent.input(input, { target: { value: 'dune' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        await fireEvent.keyDown(input, { key: 'Escape' });
        expect(screen.queryByTestId('home-assistant-search')).toBeNull();
        expect(threadHidden()).toBe(false);
        expect(screen.queryByRole('dialog')).not.toBeNull();
        await fireEvent.input(input, { target: { value: 'dunes' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        // A second Escape leaves again; a third closes the modal only with nothing to hide.
        await fireEvent.keyDown(input, { key: 'Escape' });
        expect(threadHidden()).toBe(false);
        await fireEvent.keyDown(input, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByTestId('home-assistant-layer')).toBeNull());
    });

    it('openSearch(query) opens the modal with the text as the draft, shows results, sends nothing', async () => {
        searchLibrary.mockResolvedValue(dune());
        const { component } = render(HomeAssistantBox, { data });
        await component.openSearch('dune');
        const results = await screen.findByTestId('home-assistant-results');
        expect(results.textContent).toContain('Dune');
        expect(
            (screen.getByRole('dialog').querySelector('textarea') as HTMLTextAreaElement).value,
        ).toBe('dune');
        expect(sent).toHaveLength(0);
    });
});

describe('modal: header, new conversation, history, retry, entry points', () => {
    const MINUTE = 60 * 1000;
    /** A conversation whose last message was `minutesAgo` minutes ago. */
    function historyFrom(minutesAgo: number) {
        const last = Date.now() - minutesAgo * MINUTE;
        return {
            data: {
                messages: [
                    {
                        role: 'user',
                        content: 'Something cosy?',
                        createdAt: new Date(last - 5000).toISOString(),
                    },
                    {
                        role: 'assistant',
                        content: 'Try The Long Harbour.',
                        createdAt: new Date(last).toISOString(),
                    },
                ],
            },
            error: null,
        };
    }
    // Ten minutes old: every open still starts fresh, with this one behind Continue.
    const HISTORY = historyFrom(10);

    it('has no "Open full chat" link', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await waitFor(() => expect(layer()).not.toBeNull());
        expect(screen.queryByText('Open full chat')).toBeNull();
        expect(screen.getByRole('dialog').querySelector('a[href*="/assistant"]')).toBeNull();
    });

    it('starts over with one click, no confirmation, and stores the history cutoff', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        await answer(0, 'Here is one.');
        expect(localStorage.getItem(CUTOFF_KEY)).toBeNull();

        await fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
        expect(screen.queryByText('Start over?')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
        await waitFor(() =>
            expect(screen.getByRole('dialog').textContent).not.toContain('Here is one.'),
        );
        expect(Number.isNaN(Date.parse(localStorage.getItem(CUTOFF_KEY)!))).toBe(false);
        // The empty state is back, and the next question carries no history.
        await fireEvent.click(
            within(screen.getByTestId('home-assistant-panel-chips')).getByRole('button', {
                name: 'A short film tonight',
            }),
        );
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].payload).toMatchObject({ message: 'A short film tonight' });
        expect(sent[1].payload.history).toEqual([]);
    });

    it('offers Undo in the header after "New conversation", and Undo restores the talk and the cutoff', async () => {
        localStorage.setItem(CUTOFF_KEY, '2026-12-01T10:00:00.000Z');
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        await answer(0, 'Here is one.');

        await fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
        expect(screen.getByTestId('home-assistant-cleared').textContent).toContain(
            'Conversation cleared',
        );
        expect(screen.getByTestId('home-assistant-announce').textContent).toContain(
            'Conversation cleared',
        );
        // The button the undo replaces is gone while it is offered.
        expect(screen.queryByRole('button', { name: 'New conversation' })).toBeNull();
        expect(localStorage.getItem(CUTOFF_KEY)).not.toBe('2026-12-01T10:00:00.000Z');

        await fireEvent.click(screen.getByTestId('home-assistant-undo'));
        await waitFor(() =>
            expect(screen.getByRole('dialog').textContent).toContain('Here is one.'),
        );
        expect(screen.queryByTestId('home-assistant-undo')).toBeNull();
        expect(localStorage.getItem(CUTOFF_KEY)).toBe('2026-12-01T10:00:00.000Z');
        expect(screen.getByRole('button', { name: 'New conversation' })).toBeTruthy();
        // Back to talking: the input is docked again and still focused.
        expect(document.activeElement).toBe(
            screen.getByTestId('home-assistant-panel').querySelector('textarea'),
        );
    });

    it('the Undo goes away by itself after six seconds', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        await answer(0, 'Here is one.');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            await fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
            expect(screen.getByTestId('home-assistant-undo')).toBeTruthy();
            await vi.advanceTimersByTimeAsync(5900);
            expect(screen.queryByTestId('home-assistant-undo')).not.toBeNull();
            await vi.advanceTimersByTimeAsync(200);
            expect(screen.queryByTestId('home-assistant-undo')).toBeNull();
            // Nothing earlier is offered either: it is gone.
            expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Escape closes the modal, also while the Undo is offered', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        await answer(0, 'Here is one.');
        await fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
        await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await waitFor(() => expect(layer()).toBeNull());
    });

    it('the first open after a reload waits behind Continue; Continue restores the last turns as text, without entrance motion', async () => {
        getAssistantHistory.mockResolvedValue(HISTORY);
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const dialog = await screen.findByRole('dialog');
        await fireEvent.click(await screen.findByTestId('home-assistant-continue-earlier'));
        await waitFor(() => expect(dialog.textContent).toContain('Try The Long Harbour.'));
        expect(dialog.textContent).toContain('Something cosy?');
        expect(getAssistantHistory).toHaveBeenCalledWith(50, undefined);
        // No welcome text or chips, no entrance animation, no model call.
        expect(screen.queryByTestId('home-assistant-panel-chips')).toBeNull();
        expect(dialog.querySelector('.panel-enter')).toBeNull();
        expect(dialog.querySelector('.turn-spacer')).not.toBeNull();
        expect((dialog.querySelector('.turn-spacer') as HTMLElement).style.height).toBe('0px');
        expect(sent).toHaveLength(0);

        // Asked once per page session.
        await fireEvent.keyDown(dialog, { key: 'Escape' });
        await waitFor(() => expect(layer()).toBeNull());
        await fireEvent.click(slotInput());
        await waitFor(() => expect(layer()).not.toBeNull());
        expect(getAssistantHistory).toHaveBeenCalledTimes(1);
    });

    describe('starting fresh on every open', () => {
        it('opens empty after three hours, and Continue brings the earlier talk back', async () => {
            getAssistantHistory.mockResolvedValue(historyFrom(3 * 60));
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            const dialog = await screen.findByRole('dialog');
            const resume = await screen.findByTestId('home-assistant-continue-earlier');
            expect(dialog.textContent).not.toContain('Try The Long Harbour.');
            expect(screen.getByTestId('home-assistant-panel-chips')).toBeTruthy();

            await fireEvent.click(resume);
            await waitFor(() => expect(dialog.textContent).toContain('Try The Long Harbour.'));
            expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();
            // Continuing sets no cutoff: the conversation simply goes on.
            expect(localStorage.getItem(CUTOFF_KEY)).toBeNull();
        });

        /** A server that keeps every turn and returns those after the cutoff, like the real call. */
        function serverWith(stored: Array<{ role: string; content: string; createdAt: string }>) {
            getAssistantHistory.mockImplementation(async (_limit: number, after?: string) => ({
                data: {
                    messages: stored.filter(
                        (message) => !after || Date.parse(message.createdAt) > Date.parse(after),
                    ),
                },
                error: null,
            }));
        }
        const store = (
            stored: Array<{ role: string; content: string; createdAt: string }>,
            role: string,
            content: string,
        ) => stored.push({ role, content, createdAt: new Date(Date.now() + 1000).toISOString() });

        it('the first new question leaves the earlier talk out, now and after a reload, where the new talk waits behind Continue', async () => {
            const stored = [...historyFrom(3 * 60).data.messages];
            serverWith(stored);
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            await screen.findByTestId('home-assistant-continue-earlier');
            const before = Date.now();

            const chips = screen.getByTestId('home-assistant-panel-chips');
            await fireEvent.click(within(chips).getByRole('button', { name: 'Surprise me' }));

            await waitFor(() => expect(sent).toHaveLength(1));
            // No earlier turns go to the model as context.
            expect(sent[0].payload.history).toEqual([]);
            const cutoff = localStorage.getItem(CUTOFF_KEY);
            expect(cutoff).not.toBeNull();
            expect(Date.parse(cutoff!)).toBeGreaterThanOrEqual(before - 1000);
            expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();

            store(stored, 'user', 'Surprise me');
            await answer(0, 'Here is one.');
            store(stored, 'assistant', 'Here is one.');

            // A real reload: the page is gone, only localStorage and the server remain.
            cleanup();
            sent.length = 0;
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            const dialog = await screen.findByRole('dialog');
            // The cutoff hides the old talk; the new one is set aside on open, behind Continue.
            await fireEvent.click(await screen.findByTestId('home-assistant-continue-earlier'));
            await waitFor(() => expect(dialog.textContent).toContain('Here is one.'));
            expect(dialog.textContent).not.toContain('Try The Long Harbour.');
            expect(dialog.textContent).not.toContain('Something cosy?');
            expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();
        });

        it('a question sent as the first action waits for the history, then starts fresh; after a reload its talk waits behind Continue', async () => {
            const stored = [...historyFrom(3 * 60).data.messages];
            serverWith(stored);
            const { component } = render(HomeAssistantBox, { data });
            // No click on the slot first: the question itself opens the modal.
            void component.openAssistant('What is on tonight?');
            await waitFor(() => expect(sent).toHaveLength(1));
            expect(getAssistantHistory).toHaveBeenCalledTimes(1);
            expect(sent[0].payload.history).toEqual([]);
            const dialog = screen.getByRole('dialog');
            expect(dialog.textContent).not.toContain('Try The Long Harbour.');
            expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();
            expect(localStorage.getItem(CUTOFF_KEY)).not.toBeNull();

            store(stored, 'user', 'What is on tonight?');
            await answer(0, 'Quillon at 20:15.');
            store(stored, 'assistant', 'Quillon at 20:15.');

            cleanup();
            sent.length = 0;
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            const again = await screen.findByRole('dialog');
            // The reloaded talk is set aside on open, behind Continue.
            await fireEvent.click(await screen.findByTestId('home-assistant-continue-earlier'));
            await waitFor(() => expect(again.textContent).toContain('Quillon at 20:15.'));
            expect(again.textContent).not.toContain('Try The Long Harbour.');
            expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();
        });

        it('a chip sent as the first action starts fresh, even when the earlier talk is minutes old', async () => {
            getAssistantHistory.mockResolvedValue(historyFrom(10));
            render(HomeAssistantBox, { data });
            await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
            await waitFor(() => expect(sent).toHaveLength(1));
            // No earlier turns go to the model; the old talk is not offered any more.
            expect(sent[0].payload.history).toEqual([]);
            expect(screen.getByRole('dialog').textContent).not.toContain('Try The Long Harbour.');
            expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();
            expect(localStorage.getItem(CUTOFF_KEY)).not.toBeNull();
        });

        it('an answered chip clicked first also starts fresh', async () => {
            getAssistantHistory.mockResolvedValue(historyFrom(3 * 60));
            const resolved: HomeAssistantData = {
                chatbotName: 'Lumi',
                chips: [
                    {
                        kind: 'resolved',
                        text: 'Continue The Long Harbour · S5E10',
                        answer: 'You are at S5E10.',
                        ui: [],
                    },
                ],
            };
            render(HomeAssistantBox, { data: resolved });
            await fireEvent.click(
                screen.getByRole('button', { name: 'Continue The Long Harbour · S5E10' }),
            );
            const dialog = await screen.findByRole('dialog');
            await waitFor(() => expect(dialog.textContent).toContain('You are at S5E10.'));
            expect(dialog.textContent).not.toContain('Try The Long Harbour.');
            expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();
            expect(localStorage.getItem(CUTOFF_KEY)).not.toBeNull();
        });

        it('keeps the search when the user already typed: the earlier talk waits behind Continue', async () => {
            getAssistantHistory.mockResolvedValue(historyFrom(10));
            searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
            const { component } = render(HomeAssistantBox, { data });
            await component.openSearch('Quillon');
            await screen.findByTestId('home-assistant-results');
            await waitFor(() => expect(getAssistantHistory).toHaveBeenCalled());
            await new Promise((resolve) => setTimeout(resolve, 20));
            const dialog = screen.getByRole('dialog');
            expect(screen.getByTestId('home-assistant-search')).toBeTruthy();
            expect(dialog.textContent).not.toContain('Try The Long Harbour.');

            // Clearing the text shows the empty state, with the earlier talk one click away.
            const input = dialog.querySelector('textarea') as HTMLTextAreaElement;
            await fireEvent.input(input, { target: { value: '' } });
            await fireEvent.click(await screen.findByTestId('home-assistant-continue-earlier'));
            await waitFor(() => expect(dialog.textContent).toContain('Try The Long Harbour.'));
        });

        it('offers nothing to continue after a day', async () => {
            getAssistantHistory.mockResolvedValue(historyFrom(25 * 60));
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            const dialog = await screen.findByRole('dialog');
            await screen.findByTestId('home-assistant-panel-chips');
            expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();
            expect(dialog.textContent).not.toContain('Try The Long Harbour.');
        });

        it('a conversation from an hour ago also starts fresh, with Continue behind it', async () => {
            getAssistantHistory.mockResolvedValue(historyFrom(90));
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            const dialog = await screen.findByRole('dialog');
            await fireEvent.click(await screen.findByTestId('home-assistant-continue-earlier'));
            await waitFor(() => expect(dialog.textContent).toContain('Try The Long Harbour.'));
        });
    });

    it('asks only for what came after the stored cutoff', async () => {
        localStorage.setItem(CUTOFF_KEY, '2026-12-16T21:00:00.000Z');
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await waitFor(() =>
            expect(getAssistantHistory).toHaveBeenCalledWith(50, '2026-12-16T21:00:00.000Z'),
        );
    });

    it('does not flash the empty state while the history call is out', async () => {
        let resolveHistory: (value: unknown) => void = () => {};
        getAssistantHistory.mockReturnValue(new Promise((resolve) => (resolveHistory = resolve)));
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const dialog = await screen.findByRole('dialog');
        expect(dialog.textContent).not.toContain('Ask a question, or pick a suggestion below.');
        expect(screen.queryByTestId('home-assistant-panel-chips')).toBeNull();

        resolveHistory(HISTORY);
        // Once the history is in, the empty state shows with Continue; the old talk stays behind it.
        await screen.findByTestId('home-assistant-continue-earlier');
        expect(dialog.textContent).not.toContain('Try The Long Harbour.');
        await fireEvent.click(screen.getByTestId('home-assistant-continue-earlier'));
        await waitFor(() => expect(dialog.textContent).toContain('Try The Long Harbour.'));
        expect(dialog.textContent).not.toContain('Ask a question, or pick a suggestion below.');
    });

    it('shows the empty state after the history call when there is nothing to restore', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await screen.findByTestId('home-assistant-panel-chips');
        expect(screen.getByRole('dialog').textContent).toContain(
            'Ask a question, or pick a suggestion below.',
        );
    });

    it('shows the empty state after about 600 ms when the history call hangs', async () => {
        vi.useFakeTimers();
        try {
            getAssistantHistory.mockReturnValue(new Promise(() => {}));
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            await vi.advanceTimersByTimeAsync(0);
            expect(screen.queryByRole('dialog')).not.toBeNull();
            expect(screen.queryByTestId('home-assistant-panel-chips')).toBeNull();
            await vi.advanceTimersByTimeAsync(650);
            expect(screen.getByTestId('home-assistant-panel-chips')).toBeTruthy();
        } finally {
            vi.useRealTimers();
        }
    });

    it("keeps each user's cutoff apart: another user's cutoff is not read", async () => {
        localStorage.setItem('assistant:historyCutoff:u-2', '2026-12-16T21:00:00.000Z');
        // The old, shared key is ignored too.
        localStorage.setItem('assistant:historyCutoff', '2026-12-16T22:00:00.000Z');
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await waitFor(() => expect(getAssistantHistory).toHaveBeenCalledWith(50, undefined));
    });

    it('treats a failed history call as an empty conversation', async () => {
        getAssistantHistory.mockRejectedValue(new Error('offline'));
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await screen.findByTestId('home-assistant-panel-chips');
    });

    it('does not hold a first question back for more than the history wait when the call hangs', async () => {
        vi.useFakeTimers();
        try {
            getAssistantHistory.mockReturnValue(new Promise(() => {}));
            render(HomeAssistantBox, { data });
            await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
            await vi.advanceTimersByTimeAsync(500);
            expect(sent).toHaveLength(0);
            await vi.advanceTimersByTimeAsync(200);
            expect(sent).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('"Try again" resends the failed question without adding it twice', async () => {
        render(HomeAssistantBox, { data });
        const input = slotInput();
        await fireEvent.input(input, { target: { value: 'Something cosy?' } });
        await fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(sent).toHaveLength(1));
        sent[0].handlers.onError?.({ message: 'boom', status: 500 });
        sent[0].finish();
        const retry = await screen.findByRole('button', { name: 'Try again' });

        await fireEvent.click(retry);
        await waitFor(() => expect(sent).toHaveLength(2));
        // The same question, once on screen, as a chip turn (a retry always was).
        expect(sent[1].payload).toMatchObject({ message: 'Something cosy?', origin: 'chip' });
        expect(sent[1].payload.history).toEqual([]);
        expect(screen.getByRole('dialog').querySelectorAll('.box-question')).toHaveLength(1);
        expect(screen.queryByRole('alert')).toBeNull();
        await answer(1, 'Try The Long Harbour.');
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('falls back to the non-streaming endpoint when the stream fails before any frame', async () => {
        sendAssistantMessage.mockResolvedValue({
            data: {
                response: 'From the fallback.',
                recommendedMovies: [],
                rateLimit: { remaining: 1, limit: 1, isAdmin: false },
            },
            error: null,
        });
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        sent[0].fail(new Error('network'));
        await waitFor(() =>
            expect(screen.getByRole('dialog').textContent).toContain('From the fallback.'),
        );
        expect(sendAssistantMessage).toHaveBeenCalledWith('Surprise me', [], {
            ui: true,
            origin: 'chip',
            surface: 'home',
        });
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('does not fall back once a frame arrived: it shows the error with "Try again"', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        sent[0].handlers.onStatus?.({ phase: 'model', round: 1 });
        sent[0].fail(new Error('dropped'));
        await screen.findByRole('button', { name: 'Try again' });
        expect(sendAssistantMessage).not.toHaveBeenCalled();
    });

    it('openAssistant() opens the modal without a model call, from the center', async () => {
        const { component } = render(HomeAssistantBox, { data });
        await component.openAssistant();
        await waitFor(() => expect(layer()).not.toBeNull());
        expect(sent).toHaveLength(0);
        expect(document.activeElement).toBe(screen.getByRole('dialog').querySelector('textarea'));
    });

    it('openAssistant(question) sends it as a chip turn: a link can carry any text', async () => {
        const { component } = render(HomeAssistantBox, { data });
        void component.openAssistant('  What is on tonight?  ');
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0].payload).toMatchObject({ message: 'What is on tonight?', origin: 'chip' });
        // The question waited for the history call (the quiet-gap decision), once.
        expect(getAssistantHistory).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('dialog').textContent).toContain('What is on tonight?');
    });

    it('"/" opens it, unless typing, with a modifier, or another dialog is open', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.keyDown(slotInput(), { key: '/' });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(layer()).toBeNull();

        await fireEvent.keyDown(document.body, { key: '/', ctrlKey: true });
        await fireEvent.keyDown(document.body, { key: '/', metaKey: true });
        const other = document.createElement('div');
        other.setAttribute('aria-modal', 'true');
        document.body.appendChild(other);
        await fireEvent.keyDown(document.body, { key: '/' });
        other.remove();
        expect(layer()).toBeNull();

        await fireEvent.keyDown(document.body, { key: '/' });
        await waitFor(() => expect(layer()).not.toBeNull());
    });

    it('shows the "/" hint next to the slot input only while it is idle', async () => {
        render(HomeAssistantBox, { data });
        expect(screen.getByTestId('home-assistant-shortcut').textContent).toBe('/');
        expect(slotInput().getAttribute('aria-keyshortcuts')).toBe('/');
        await fireEvent.focus(slotInput());
        await waitFor(() => expect(screen.queryByTestId('home-assistant-shortcut')).toBeNull());
    });

    it('returns focus to the element that opened it when it was not the slot', async () => {
        const opener = document.createElement('button');
        document.body.appendChild(opener);
        try {
            const { component } = render(HomeAssistantBox, { data });
            opener.focus();
            await component.openAssistant();
            await waitFor(() => expect(layer()).not.toBeNull());
            await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
            await waitFor(() => expect(layer()).toBeNull());
            await waitFor(() => expect(document.activeElement).toBe(opener));
        } finally {
            opener.remove();
        }
    });
});

describe('abort paths, a slow stream, scroll lock and announcements', () => {
    async function ask() {
        const view = render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        await screen.findByTestId('home-assistant-waiting');
        return view;
    }
    const autoPlay = {
        type: 'client_action',
        action: 'play',
        href: '/watch/11111111-1111-4111-8111-111111111111',
        title: 'Paper Lantern',
        auto: true,
    } as never;

    it('does not navigate when the model auto-plays after the user closed the modal', async () => {
        await ask();
        await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await waitFor(() => expect(layer()).toBeNull());
        sent[0].handlers.onUi?.(autoPlay);
        await answer(0, 'Playing it.');
        expect(navigateToWatch).not.toHaveBeenCalled();
    });

    it('still navigates for an auto-play while the modal is open', async () => {
        await ask();
        sent[0].handlers.onUi?.(autoPlay);
        await waitFor(() => expect(navigateToWatch).toHaveBeenCalledTimes(1));
    });

    it('ignores a late answer after unmounting, and aborts the request', async () => {
        const { unmount } = await ask();
        const request = sent[0];
        unmount();
        expect(request.signal?.aborted).toBe(true);
        expect(() => {
            request.handlers.onText?.('late');
            request.handlers.onUi?.(autoPlay);
            request.handlers.onDone?.(done('Late answer.') as never);
            request.handlers.onError?.({ message: 'boom', status: 500 });
        }).not.toThrow();
        request.finish();
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(navigateToWatch).not.toHaveBeenCalled();
        expect(document.body.textContent).not.toContain('Late answer.');
    });

    it('"New conversation" during a stream stops it, and a late answer is not shown', async () => {
        await ask();
        sent[0].handlers.onStatus?.({ phase: 'model', round: 1 });
        await fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
        await waitFor(() => expect(screen.queryByTestId('home-assistant-waiting')).toBeNull());
        expect(sent[0].signal?.aborted).toBe(true);
        const dialog = screen.getByRole('dialog');
        expect(dialog.querySelectorAll('.box-question')).toHaveLength(0);

        sent[0].handlers.onDone?.(done('Late answer.') as never);
        sent[0].finish();
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(dialog.textContent).not.toContain('Late answer.');
        expect(screen.queryByRole('alert')).toBeNull();
        // The box is usable again: a new question goes out.
        await fireEvent.click(
            within(screen.getByTestId('home-assistant-panel-chips')).getByRole('button', {
                name: 'Surprise me',
            }),
        );
        await waitFor(() => expect(sent).toHaveLength(2));
    });

    it('shows no error banner for an AbortError', async () => {
        await ask();
        sent[0].fail(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        await waitFor(() => expect(screen.queryByTestId('home-assistant-waiting')).toBeNull());
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
        expect(sendAssistantMessage).not.toHaveBeenCalled();
    });

    describe('a stalled stream', () => {
        afterEach(() => vi.useRealTimers());

        async function askFake() {
            vi.useFakeTimers();
            render(HomeAssistantBox, { data });
            await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
            await vi.advanceTimersByTimeAsync(0);
            expect(sent).toHaveLength(1);
        }

        it('offers Stop after about 8 s without a frame, and Stop ends the wait without an error', async () => {
            await askFake();
            await vi.advanceTimersByTimeAsync(7900);
            expect(screen.queryByTestId('home-assistant-stalled')).toBeNull();
            await vi.advanceTimersByTimeAsync(200);
            expect(screen.getByTestId('home-assistant-stalled').textContent).toContain(
                'Taking longer than usual',
            );
            expect(screen.getByTestId('home-assistant-announce').textContent).toContain(
                'Taking longer than usual',
            );

            await fireEvent.click(screen.getByTestId('home-assistant-stop'));
            expect(sent[0].signal?.aborted).toBe(true);
            expect(screen.queryByTestId('home-assistant-waiting')).toBeNull();
            expect(screen.queryByTestId('home-assistant-stalled')).toBeNull();
            expect(screen.queryByRole('alert')).toBeNull();

            sent[0].handlers.onDone?.(done('Late answer.') as never);
            sent[0].finish();
            await vi.advanceTimersByTimeAsync(0);
            expect(screen.getByRole('dialog').textContent).not.toContain('Late answer.');
            expect(screen.queryByRole('alert')).toBeNull();
        });

        it('every frame starts the 8 s over', async () => {
            await askFake();
            await vi.advanceTimersByTimeAsync(7000);
            sent[0].handlers.onStatus?.({ phase: 'tool', round: 1, tool: 'search_media' });
            await vi.advanceTimersByTimeAsync(7000);
            expect(screen.queryByTestId('home-assistant-stalled')).toBeNull();
            await vi.advanceTimersByTimeAsync(1100);
            expect(screen.getByTestId('home-assistant-stalled')).toBeTruthy();
            // A frame after the stall takes the notice away again.
            sent[0].handlers.onStatus?.({ phase: 'model', round: 2 });
            await vi.advanceTimersByTimeAsync(0);
            expect(screen.queryByTestId('home-assistant-stalled')).toBeNull();
        });

        it('never shows once the answer is done', async () => {
            await askFake();
            sent[0].handlers.onDone?.(done('Quick one.') as never);
            sent[0].finish();
            await vi.advanceTimersByTimeAsync(20_000);
            expect(screen.queryByTestId('home-assistant-stalled')).toBeNull();
        });
    });

    it('locks the page scroll while the modal is open and gives it back on close', async () => {
        render(HomeAssistantBox, { data });
        expect(document.body.style.overflow).toBe('');
        await fireEvent.click(slotInput());
        await waitFor(() => expect(document.body.style.overflow).toBe('hidden'));
        await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await waitFor(() => expect(document.body.style.overflow).toBe(''));
    });

    it('gives the page scroll back when unmounted while open', async () => {
        const { unmount } = render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await waitFor(() => expect(document.body.style.overflow).toBe('hidden'));
        unmount();
        expect(document.body.style.overflow).toBe('');
    });

    it('renders text deltas once per animation frame, not once per delta', async () => {
        await ask();
        const raf = vi.spyOn(globalThis, 'requestAnimationFrame');
        try {
            for (const part of ['One ', 'two ', 'three ', 'four ', 'five']) {
                sent[0].handlers.onText?.(part);
            }
            expect(raf).toHaveBeenCalledTimes(1);
            await waitFor(() =>
                expect(
                    screen
                        .getByTestId('home-assistant-waiting')
                        .querySelector('[data-streaming-answer]')?.textContent,
                ).toContain('One two three four five'),
            );
        } finally {
            raf.mockRestore();
        }
    });

    it('keeps role=status on the thinking line only; the streaming answer is aria-busy', async () => {
        await ask();
        const waiting = screen.getByTestId('home-assistant-waiting');
        expect(waiting.getAttribute('role')).toBeNull();
        expect(screen.getByTestId('home-assistant-status').getAttribute('role')).toBe('status');

        sent[0].handlers.onText?.('Two picks');
        await waitFor(() =>
            expect(waiting.querySelector('[data-streaming-answer]')).not.toBeNull(),
        );
        expect(waiting.querySelector('[role="status"]')).toBeNull();
        expect(waiting.querySelector('[data-testid="box-answer"]')?.getAttribute('aria-busy')).toBe(
            'true',
        );
    });

    it('announces "Answer ready" once through the persistent live region', async () => {
        await ask();
        const live = screen.getByTestId('home-assistant-announce');
        expect(live.getAttribute('role')).toBe('status');
        expect(live.textContent?.trim()).toBe('');
        sent[0].handlers.onText?.('Two picks for tonight.');
        await new Promise((resolve) => setTimeout(resolve, 40));
        expect(live.textContent?.trim()).toBe('');
        await answer(0, 'Two picks for tonight.');
        expect(screen.getByTestId('home-assistant-announce')).toBe(live);
        expect(live.textContent?.trim()).toBe('Answer ready');
        // The finished answer is not busy any more.
        expect(
            screen
                .getByRole('dialog')
                .querySelector('[data-testid="box-answer"]')
                ?.getAttribute('aria-busy'),
        ).toBeNull();
    });
});

describe('season and episode drill-in', () => {
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const seasonNode = (number: number, episodeCount = 12, watchedCount = 0) => ({
        id: `s${number}`,
        seasonNumber: number,
        title: `Season ${number}`,
        episodeCount,
        watchedCount,
        episodes: { href: `/api/series/q/episodes?season=${number}` },
    });
    const episodeNode = (number: number, finished = false, hasFile = true) => ({
        id: `e${number}`,
        catalogId: uuid(number),
        type: 'episode',
        ids: {},
        title: `Lights ${number}`,
        images: {},
        durationMs: 45 * 60000,
        context: { episodeNumber: number },
        progress: { finished, positionMs: null, durationMs: null, fraction: null, updatedAt: null },
        availability: { isAvailable: hasFile, hasFile, canRequest: false },
    });
    const ok = (items: unknown[]) => ({ data: { items }, error: null, status: 200 });

    async function typeInPanel(text: string) {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const panel = await screen.findByTestId('home-assistant-panel');
        const input = panel.querySelector('textarea') as HTMLTextAreaElement;
        await fireEvent.input(input, { target: { value: text } });
        return input;
    }
    const caret = (input: HTMLTextAreaElement, start: number, end = start) =>
        input.setSelectionRange(start, end);

    /** A series result with two seasons; the seasons list is on screen. */
    async function drilled() {
        searchLibrary.mockResolvedValue({
            data: { items: [result('Quillon'), result('Quillon Film', 'movie')] },
            error: null,
        });
        getSeriesSeasons.mockResolvedValue(ok([seasonNode(1, 12, 12), seasonNode(2, 12, 7)]));
        getSeriesEpisodes.mockImplementation(async (_id: string, season: number) =>
            ok(
                season === 2
                    ? [
                          episodeNode(1, true),
                          episodeNode(2, true),
                          episodeNode(3, false, false),
                          episodeNode(4),
                          episodeNode(14),
                      ]
                    : [episodeNode(1, true), episodeNode(2, true)],
            ),
        );
        const input = await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        await fireEvent.click(screen.getByTestId('home-assistant-result-drill'));
        await screen.findAllByTestId('home-assistant-drill-season');
        return input;
    }
    const seasonRows = () => screen.queryAllByTestId('home-assistant-drill-season');
    const episodeRows = () => screen.queryAllByTestId('home-assistant-drill-episode');
    const resultsShown = () => screen.queryByTestId('home-assistant-results') !== null;

    it('turns the chevron of a series row into a labelled button and drills in without opening the row', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [result('Quillon'), result('Quillon Film', 'movie')] },
            error: null,
        });
        getSeriesSeasons.mockResolvedValue(ok([seasonNode(1), seasonNode(2)]));
        await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        const buttons = screen.getAllByTestId('home-assistant-result-drill');
        expect(buttons).toHaveLength(1);
        expect(buttons[0].tagName).toBe('BUTTON');
        expect(buttons[0].getAttribute('aria-label')).toBe('Browse seasons');
        expect(buttons[0].getAttribute('tabindex')).toBe('-1');
        await fireEvent.click(buttons[0]);
        await screen.findAllByTestId('home-assistant-drill-season');
        expect(openHandler).not.toHaveBeenCalled();
        expect(getSeriesSeasons).toHaveBeenCalledWith('Quillon', expect.anything());
        expect(resultsShown()).toBe(false);
        expect(screen.getByRole('listbox').getAttribute('aria-label')).toBe('Seasons of Quillon');
        expect(screen.getByTestId('home-assistant-drill-crumb').textContent).toContain('Quillon');
    });

    it('shows no browse button on a series the library lacks', async () => {
        searchLibrary.mockResolvedValue({
            data: {
                items: [result('Quillon', 'series', { availability: { isAvailable: false } })],
            },
            error: null,
        });
        await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        expect(screen.queryByTestId('home-assistant-result-drill')).toBeNull();
    });

    it('lists seasons with progress, preselects the next-up season and keeps the input text', async () => {
        const input = await drilled();
        expect(seasonRows()).toHaveLength(2);
        expect(seasonRows()[1].textContent).toContain('7/12 watched');
        expect(seasonRows()[1].getAttribute('aria-selected')).toBe('true');
        expect(input.value).toBe('Quillon');
        expect(input.getAttribute('aria-activedescendant')).toBe('home-assistant-drill-seasons-1');
        expect(input.getAttribute('role')).toBe('combobox');
        expect(input.getAttribute('aria-controls')).toBe('home-assistant-drill');
        expect(screen.getByTestId('home-assistant-drill-live').textContent).toContain('2 seasons');
    });

    it('shows three skeleton rows while loading, then an error row with a retry', async () => {
        searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
        getSeriesSeasons.mockResolvedValueOnce({ data: null, error: 'boom', status: 500 });
        getSeriesSeasons.mockResolvedValueOnce(ok([seasonNode(1), seasonNode(2)]));
        await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        await fireEvent.click(screen.getByTestId('home-assistant-result-drill'));
        await screen.findByTestId('home-assistant-drill-error');
        await fireEvent.click(screen.getByTestId('home-assistant-drill-retry'));
        await screen.findAllByTestId('home-assistant-drill-season');
        expect(getSeriesSeasons).toHaveBeenCalledTimes(2);
    });

    it('shows three skeletons before the answer arrives', async () => {
        searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
        getSeriesSeasons.mockReturnValue(new Promise(() => {}));
        await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        await fireEvent.click(screen.getByTestId('home-assistant-result-drill'));
        expect(await screen.findAllByTestId('home-assistant-drill-skeleton')).toHaveLength(3);
    });

    it('skips the seasons level for a single-season series', async () => {
        searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
        getSeriesSeasons.mockResolvedValue(ok([seasonNode(1)]));
        getSeriesEpisodes.mockResolvedValue(ok([episodeNode(1, true), episodeNode(2)]));
        await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        await fireEvent.click(screen.getByTestId('home-assistant-result-drill'));
        await screen.findAllByTestId('home-assistant-drill-episode');
        expect(seasonRows()).toHaveLength(0);
        expect(screen.getByRole('listbox').getAttribute('aria-label')).toBe('Season 1 of Quillon');
    });

    describe('Right Arrow on a picked series row', () => {
        async function pickSeries() {
            searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
            getSeriesSeasons.mockResolvedValue(ok([seasonNode(1), seasonNode(2)]));
            const input = await typeInPanel('Quillon');
            await screen.findByTestId('home-assistant-results');
            await fireEvent.keyDown(input, { key: 'ArrowDown' });
            return input;
        }

        it('drills in with the caret at the end and nothing selected', async () => {
            const input = await pickSeries();
            caret(input, 7);
            await fireEvent.keyDown(input, { key: 'ArrowRight' });
            await screen.findAllByTestId('home-assistant-drill-season');
        });

        it('moves the caret instead when it is inside the text, a selection exists, or an IME composes', async () => {
            const input = await pickSeries();
            caret(input, 3);
            await fireEvent.keyDown(input, { key: 'ArrowRight' });
            caret(input, 0, 7);
            await fireEvent.keyDown(input, { key: 'ArrowRight' });
            caret(input, 7);
            await fireEvent.keyDown(input, { key: 'ArrowRight', isComposing: true });
            expect(getSeriesSeasons).not.toHaveBeenCalled();
            expect(resultsShown()).toBe(true);
        });

        it('does nothing without a picked row or on a multi-line draft', async () => {
            searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
            const input = await typeInPanel('Quillon');
            await screen.findByTestId('home-assistant-results');
            caret(input, 7);
            await fireEvent.keyDown(input, { key: 'ArrowRight' });
            expect(getSeriesSeasons).not.toHaveBeenCalled();
        });
    });

    describe('keys inside the drill', () => {
        it('Left goes back only with the caret at position 0', async () => {
            const input = await drilled();
            caret(input, 3);
            await fireEvent.keyDown(input, { key: 'ArrowLeft' });
            expect(seasonRows()).toHaveLength(2);
            caret(input, 0, 3);
            await fireEvent.keyDown(input, { key: 'ArrowLeft' });
            expect(seasonRows()).toHaveLength(2);
            caret(input, 0);
            await fireEvent.keyDown(input, { key: 'ArrowLeft', isComposing: true });
            expect(seasonRows()).toHaveLength(2);
            await fireEvent.keyDown(input, { key: 'ArrowLeft' });
            await waitFor(() => expect(resultsShown()).toBe(true));
            expect(input.value).toBe('Quillon');
        });

        it('Backspace goes back only on an empty input, and puts the query back when leaving the top', async () => {
            const input = await drilled();
            await fireEvent.keyDown(input, { key: 'Backspace' });
            expect(seasonRows()).toHaveLength(2);
            await fireEvent.input(input, { target: { value: '' } });
            expect(seasonRows()).toHaveLength(2);
            await fireEvent.keyDown(input, { key: 'Backspace' });
            await waitFor(() => expect(resultsShown()).toBe(true));
            expect(input.value).toBe('Quillon');
        });

        it('Right, Down and Enter walk seasons to episodes and open one; Ctrl+Enter plays', async () => {
            const input = await drilled();
            // Right drills into the picked season (the next-up one).
            caret(input, 7);
            await fireEvent.keyDown(input, { key: 'ArrowRight' });
            await screen.findAllByTestId('home-assistant-drill-episode');
            expect(input.getAttribute('aria-activedescendant')).toBe(
                'home-assistant-drill-episodes-3',
            );
            expect(screen.getByRole('listbox').getAttribute('aria-label')).toBe(
                'Season 2 of Quillon',
            );
            expect(screen.getByTestId('home-assistant-drill-live').textContent).toContain(
                'Season 2, 5 episodes',
            );
            await fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
            expect(navigateToWatch).toHaveBeenCalledWith(uuid(4));
            expect(sent).toHaveLength(0);
        });

        it('Enter on a season drills in, Enter on an episode opens it, and neither asks the assistant', async () => {
            const input = await drilled();
            await fireEvent.keyDown(input, { key: 'ArrowUp' });
            expect(input.getAttribute('aria-activedescendant')).toBe(
                'home-assistant-drill-seasons-0',
            );
            await fireEvent.keyDown(input, { key: 'Enter' });
            await screen.findAllByTestId('home-assistant-drill-episode');
            await fireEvent.keyDown(input, { key: 'Enter' });
            expect(openHandler).toHaveBeenCalledWith(
                expect.objectContaining({ title: 'Lights 1' }),
                expect.anything(),
            );
            expect(sent).toHaveLength(0);
        });

        it('Ctrl+Enter does not play an episode without a file', async () => {
            const input = await drilled();
            await fireEvent.keyDown(input, { key: 'Enter' });
            await screen.findAllByTestId('home-assistant-drill-episode');
            await fireEvent.keyDown(input, { key: 'ArrowUp' });
            expect(input.getAttribute('aria-activedescendant')).toBe(
                'home-assistant-drill-episodes-2',
            );
            await fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
            expect(navigateToWatch).not.toHaveBeenCalled();
            expect(episodeRows()[2].getAttribute('aria-disabled')).toBe('true');
        });

        it('Escape goes back one level at a time, keeps the text, and only then closes the modal', async () => {
            const input = await drilled();
            await fireEvent.keyDown(input, { key: 'Enter' });
            await screen.findAllByTestId('home-assistant-drill-episode');
            await fireEvent.keyDown(input, { key: 'Escape' });
            await waitFor(() => expect(seasonRows()).toHaveLength(2));
            await fireEvent.keyDown(input, { key: 'Escape' });
            await waitFor(() => expect(resultsShown()).toBe(true));
            expect(input.value).toBe('Quillon');
            expect(screen.getByTestId('home-assistant-panel')).toBeTruthy();
            await fireEvent.keyDown(input, { key: 'Escape' });
            await waitFor(() => expect(layer()).toBeNull());
        });

        it('Back restores the active season row', async () => {
            const input = await drilled();
            expect(input.getAttribute('aria-activedescendant')).toBe(
                'home-assistant-drill-seasons-1',
            );
            await fireEvent.keyDown(input, { key: 'Enter' });
            await screen.findAllByTestId('home-assistant-drill-episode');
            await fireEvent.keyDown(input, { key: 'Escape' });
            await waitFor(() => expect(seasonRows()).toHaveLength(2));
            expect(input.getAttribute('aria-activedescendant')).toBe(
                'home-assistant-drill-seasons-1',
            );
        });

        it('narrows the level locally while typing, with no new search', async () => {
            const input = await drilled();
            await fireEvent.keyDown(input, { key: 'Enter' });
            await screen.findAllByTestId('home-assistant-drill-episode');
            const searches = searchLibrary.mock.calls.length;
            await fireEvent.input(input, { target: { value: 'Quillon 4' } });
            await waitFor(() => expect(episodeRows()).toHaveLength(1));
            expect(episodeRows()[0].textContent).toContain('Lights 4');
            await fireEvent.input(input, { target: { value: 'Quillon s2e14' } });
            await waitFor(() => expect(episodeRows()[0].textContent).toContain('Lights 14'));
            expect(episodeRows()).toHaveLength(1);
            expect(searchLibrary.mock.calls.length).toBe(searches);
        });

        it('leaves the drill when the query itself is edited', async () => {
            const input = await drilled();
            await fireEvent.input(input, { target: { value: 'Quil' } });
            await waitFor(() => expect(seasonRows()).toHaveLength(0));
        });
    });

    it('dims an episode without a file, marks a watched one and plays from the row button', async () => {
        const input = await drilled();
        await fireEvent.keyDown(input, { key: 'Enter' });
        await screen.findAllByTestId('home-assistant-drill-episode');
        const rows = episodeRows();
        expect(
            rows[0].querySelector('[data-testid="home-assistant-drill-watched"]'),
        ).not.toBeNull();
        expect(rows[2].classList.contains('dim')).toBe(true);
        expect(rows[2].querySelector('[data-testid="home-assistant-drill-play"]')).toBeNull();
        await fireEvent.click(rows[3].querySelector('[data-testid="home-assistant-drill-play"]')!);
        expect(navigateToWatch).toHaveBeenCalledWith(uuid(4));
    });

    it('ignores a season answer that arrives after going back', async () => {
        searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
        let resolve!: (value: unknown) => void;
        getSeriesSeasons.mockReturnValue(new Promise((r) => (resolve = r)));
        const input = await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        await fireEvent.click(screen.getByTestId('home-assistant-result-drill'));
        await fireEvent.keyDown(input, { key: 'Escape' });
        await waitFor(() => expect(resultsShown()).toBe(true));
        resolve(ok([seasonNode(1), seasonNode(2)]));
        await new Promise((r) => setTimeout(r, 0));
        expect(seasonRows()).toHaveLength(0);
        expect(resultsShown()).toBe(true);
    });
});

describe('contradiction line', () => {
    it('shows "Nothing in your library matches" for an empty search without an answer', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const panel = await screen.findByTestId('home-assistant-panel');
        await fireEvent.input(panel.querySelector('textarea')!, { target: { value: 'Quillon' } });
        expect(await screen.findByTestId('home-assistant-no-results')).toBeTruthy();
    });

    it('does not show it under a quick answer that is loading or done', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const panel = await screen.findByTestId('home-assistant-panel');
        await fireEvent.input(panel.querySelector('textarea')!, {
            target: { value: 'wann läuft Quillon' },
        });
        await waitFor(() => expect(sent).toHaveLength(1), { timeout: 2500 });
        // Loading: the empty results are settled, the answer is on its way.
        await screen.findByTestId('home-assistant-quick');
        expect(screen.queryByTestId('home-assistant-no-results')).toBeNull();
        sent[0].handlers.onDone?.(done('Heute um 20:15.') as never);
        sent[0].finish();
        await waitFor(() =>
            expect(screen.getByTestId('home-assistant-quick').textContent).toContain('20:15'),
        );
        expect(screen.queryByTestId('home-assistant-no-results')).toBeNull();
    });
});

describe('input position', () => {
    const modalInput = () =>
        screen.getByTestId('home-assistant-panel').querySelector('textarea') as HTMLTextAreaElement;
    const composer = () =>
        screen.getByTestId('home-assistant-panel').querySelector('form.panel-input-row')!;

    it('sits under the header while empty or searching, and docks to the bottom after the first answer', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await screen.findByTestId('home-assistant-panel');
        expect(composer().getAttribute('data-docked')).toBe('false');
        // After the header in the DOM: Tab and the eye go the same way.
        const panel = screen.getByTestId('home-assistant-panel');
        const kids = [...panel.children];
        expect(kids.indexOf(composer())).toBeLessThan(
            kids.indexOf(panel.querySelector('.panel-scroll')!),
        );

        const input = modalInput();
        searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
        await fireEvent.input(input, { target: { value: 'Quillon' } });
        await screen.findAllByRole('option');
        expect(composer().getAttribute('data-docked')).toBe('false');

        await fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(composer().getAttribute('data-docked')).toBe('true');
        // The same node, and it kept the focus across the move.
        expect(modalInput()).toBe(input);
        expect(document.activeElement).toBe(input);
        await answer(0, 'An answer.');
        expect(composer().getAttribute('data-docked')).toBe('true');
    });

    it('docks after Continue earlier, and returns to the top once the conversation is cleared', async () => {
        getAssistantHistory.mockResolvedValue({
            data: {
                messages: [
                    {
                        role: 'user',
                        content: 'Something cosy?',
                        createdAt: new Date(Date.now() - 600_000).toISOString(),
                    },
                    {
                        role: 'assistant',
                        content: 'Try The Long Harbour.',
                        createdAt: new Date(Date.now() - 590_000).toISOString(),
                    },
                ],
            },
            error: null,
        });
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        const resume = await screen.findByTestId('home-assistant-continue-earlier');
        expect(composer().getAttribute('data-docked')).toBe('false');
        await fireEvent.click(resume);
        await waitFor(() => expect(composer().getAttribute('data-docked')).toBe('true'));
        await fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
        await waitFor(() => expect(composer().getAttribute('data-docked')).toBe('false'));
    });

    it('slides once with the Web Animations API, and not at all with reduced motion', async () => {
        const animate = vi.fn(() => ({ cancel: vi.fn(), finished: Promise.resolve() }));
        const original = HTMLElement.prototype.animate;
        HTMLElement.prototype.animate = animate as never;
        const top = 40;
        const rect = vi
            .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
            .mockImplementation(function (this: HTMLElement) {
                const docked = this.getAttribute?.('data-docked') === 'true';
                const y = this.classList?.contains('panel-input-row') ? (docked ? 700 : top) : 0;
                return {
                    top: y,
                    bottom: y,
                    left: 0,
                    right: 0,
                    width: 0,
                    height: 0,
                    x: 0,
                    y,
                } as DOMRect;
            });
        try {
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            await screen.findByTestId('home-assistant-panel');
            await fireEvent.input(modalInput(), { target: { value: 'first' } });
            await fireEvent.keyDown(modalInput(), { key: 'Enter' });
            await waitFor(() => expect(sent).toHaveLength(1));
            // The panel's own transitions animate too: pick the input's slide out.
            const slides = () =>
                (
                    animate.mock.calls as unknown as Array<
                        [Array<{ transform?: string }>, { duration: number }]
                    >
                ).filter(([frames]) => frames[0]?.transform?.startsWith('translateY('));
            await waitFor(() => expect(slides()).toHaveLength(1));
            const [frames, options] = slides()[0];
            expect(frames[0].transform).toBe('translateY(-660px)');
            expect(frames[1].transform).toBe('translateY(0)');
            expect(options.duration).toBe(240);
        } finally {
            rect.mockRestore();
            HTMLElement.prototype.animate = original;
        }
    });

    it('does not slide with prefers-reduced-motion', async () => {
        const animate = vi.fn(() => ({ cancel: vi.fn(), finished: Promise.resolve() }));
        const original = HTMLElement.prototype.animate;
        HTMLElement.prototype.animate = animate as never;
        const media = vi.spyOn(window, 'matchMedia').mockImplementation(
            (query: string) =>
                ({
                    matches: query.includes('reduce'),
                    media: query,
                    addEventListener: vi.fn(),
                    removeEventListener: vi.fn(),
                }) as never,
        );
        const rect = vi
            .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
            .mockImplementation(function (this: HTMLElement) {
                const docked = this.getAttribute?.('data-docked') === 'true';
                const y = this.classList?.contains('panel-input-row') ? (docked ? 700 : 40) : 0;
                return {
                    top: y,
                    bottom: y,
                    left: 0,
                    right: 0,
                    width: 0,
                    height: 0,
                    x: 0,
                    y,
                } as DOMRect;
            });
        try {
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            await screen.findByTestId('home-assistant-panel');
            await fireEvent.input(modalInput(), { target: { value: 'first' } });
            await fireEvent.keyDown(modalInput(), { key: 'Enter' });
            await waitFor(() => expect(composer().getAttribute('data-docked')).toBe('true'));
            const slides = (
                animate.mock.calls as unknown as Array<[Array<{ transform?: string }>]>
            ).filter(([frames]) => frames[0]?.transform?.startsWith('translateY('));
            expect(slides).toHaveLength(0);
        } finally {
            rect.mockRestore();
            media.mockRestore();
            HTMLElement.prototype.animate = original;
        }
    });

    describe('on a phone', () => {
        const original = window.innerWidth;
        beforeEach(() =>
            Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 }),
        );
        afterEach(() =>
            Object.defineProperty(window, 'innerWidth', { configurable: true, value: original }),
        );

        it('stays at the bottom, next to the keyboard, empty or not', async () => {
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            await screen.findByTestId('home-assistant-panel');
            expect(composer().getAttribute('data-docked')).toBe('true');
            searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
            await fireEvent.input(modalInput(), { target: { value: 'Quillon' } });
            await screen.findAllByRole('option');
            expect(composer().getAttribute('data-docked')).toBe('true');
        });

        it('hides the question chips and collapses the filters into one row while typing', async () => {
            searchLibrary.mockResolvedValue({
                data: { items: [result('Quillon Harbour'), result('Quillon Two', 'movie')] },
                error: null,
            });
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            await screen.findByTestId('home-assistant-panel');
            await fireEvent.input(modalInput(), { target: { value: 'quillon' } });
            await screen.findAllByRole('option');
            expect(screen.queryByTestId('home-assistant-questions')).toBeNull();
            expect(screen.getByTestId('home-assistant-filters').classList.contains('compact')).toBe(
                true,
            );
        });
    });

    it('keeps the question chips and the wrapping filters on a wider screen', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [result('Quillon Harbour'), result('Quillon Two', 'movie')] },
            error: null,
        });
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await screen.findByTestId('home-assistant-panel');
        await fireEvent.input(modalInput(), { target: { value: 'quillon' } });
        await screen.findAllByRole('option');
        expect(screen.getByTestId('home-assistant-questions')).toBeTruthy();
        expect(screen.getByTestId('home-assistant-filters').classList.contains('compact')).toBe(
            false,
        );
    });
});

describe('poster row on the first screen', () => {
    const SERIES_ID = '33333333-3333-4333-8333-333333333333';
    const EPISODE_ID = '44444444-4444-4444-8444-444444444444';
    const movie = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
        externalIds: { internal: id },
        title,
        mediaType: 'series' as const,
        overview: '',
        genres: [],
        isAvailable: true,
        canRequest: false,
        actionUrl: `/watch/${EPISODE_ID}`,
        actionType: 'watch' as const,
        ...extra,
    });
    const continueTile = {
        kind: 'continue' as const,
        movie: movie(SERIES_ID, 'The Long Harbour S3E5: Tides', {
            episode: {
                id: EPISODE_ID,
                seriesTitle: 'The Long Harbour',
                seasonNumber: 3,
                episodeNumber: 5,
            },
        }),
    };
    const newTile = {
        kind: 'new' as const,
        movie: movie('s-2', 'Quillon Harbour S1E2', {
            actionUrl: '',
            actionType: 'unavailable' as const,
            isAvailable: false,
            episode: undefined,
        }),
    };
    const pickTile = {
        kind: 'pick' as const,
        movie: movie('m-1', 'Seashell Winter', {
            mediaType: 'movie' as const,
            actionUrl: '/watch/m-1',
        }),
    };
    const chips: HomeAssistantData['chips'] = [
        {
            kind: 'resolved',
            text: 'Continue The Long Harbour · S3E5',
            answer: 'You are at S3E5.',
            ui: [{ type: 'cards', layout: 'list', items: [continueTile.movie] }],
        },
        { kind: 'history', template: 'new_this_week' },
        { kind: 'history', template: 'similar', title: 'Seashell Winter' },
        { kind: 'ai', text: 'Something short tonight' },
        { kind: 'fixed', key: 'what_to_watch' },
        { kind: 'fixed', key: 'surprise_me' },
    ];
    const withTiles: HomeAssistantData = {
        chatbotName: 'Lumi',
        chips,
        tiles: [continueTile, newTile, pickTile],
    };
    const row = () => screen.findByTestId('home-assistant-tiles');

    it('shows one row of poster tiles with the title and a short line each, in the given order', async () => {
        render(HomeAssistantBox, { data: withTiles });
        await fireEvent.click(slotInput());
        const group = await row();
        const tiles = [...group.querySelectorAll('button.tile')];
        expect(tiles.map((tile) => tile.getAttribute('aria-label'))).toEqual([
            'The Long Harbour, S3E5',
            'Quillon Harbour S1E2, New',
            'Seashell Winter, Pick',
        ]);
        expect(tiles[0].textContent).toContain('The Long Harbour');
        expect(tiles[0].textContent).toContain('S3E5');
        // The poster comes from the card's ids; its frame is there before it loads.
        const img = tiles[0].querySelector('img')!;
        expect(img.getAttribute('src')).toContain(SERIES_ID);
        expect(img.getAttribute('loading')).toBe('eager');
        expect(img.getAttribute('width')).toBe('96');
        expect(img.getAttribute('height')).toBe('144');
        expect(tiles[0].querySelector('.poster')).toBeTruthy();
    });

    it('keeps the tint and shows the first letter when the poster fails', async () => {
        render(HomeAssistantBox, { data: withTiles });
        await fireEvent.click(slotInput());
        const first = (await row()).querySelector('button.tile')!;
        await fireEvent.error(first.querySelector('img')!);
        expect(first.querySelector('img')).toBeNull();
        expect(first.querySelector('.initial')!.textContent).toBe('T');
    });

    it('plays a tile that can be played, the way a card in an answer does', async () => {
        render(HomeAssistantBox, { data: withTiles });
        await fireEvent.click(slotInput());
        await fireEvent.click((await row()).querySelectorAll('button.tile')[0]);
        expect(navigateToWatch).toHaveBeenCalledWith(EPISODE_ID);
        await waitFor(() => expect(layer()).toBeNull());
    });

    it('opens the details of a tile that cannot be played yet, and of a pick without a play target', async () => {
        const { openMediaModal } = await import('$lib/utils/modal-utils');
        vi.mocked(openMediaModal).mockClear();
        render(HomeAssistantBox, {
            data: {
                ...withTiles,
                tiles: [
                    continueTile,
                    newTile,
                    {
                        ...pickTile,
                        movie: { ...pickTile.movie, actionType: 'unavailable' as const },
                    },
                ],
            },
        });
        await fireEvent.click(slotInput());
        await fireEvent.click((await row()).querySelectorAll('button.tile')[1]);
        expect(openMediaModal).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Quillon Harbour S1E2' }),
            '',
        );
        expect(navigateToWatch).not.toHaveBeenCalled();
    });

    it('leaves out the chips that only name a tile, and keeps the others (four at most)', async () => {
        render(HomeAssistantBox, { data: withTiles });
        await fireEvent.click(slotInput());
        await row();
        const labels = [
            ...screen.getByTestId('home-assistant-panel-chips').querySelectorAll('button'),
        ].map((chip) => chip.textContent?.trim());
        expect(labels).not.toContain('Continue The Long Harbour · S3E5');
        expect(labels).toHaveLength(4);
        expect(labels).toContain('Something short tonight');
        // The slot under the hero keeps every chip.
        expect(
            within(slot()).getAllByRole('button', { name: /Continue The Long Harbour/ }),
        ).toHaveLength(1);
    });

    it('shows no row with fewer than two tiles, and then keeps every chip', async () => {
        render(HomeAssistantBox, { data: { ...withTiles, tiles: [continueTile] } });
        await fireEvent.click(slotInput());
        await screen.findByTestId('home-assistant-panel-chips');
        expect(screen.queryByTestId('home-assistant-tiles')).toBeNull();
        expect(
            screen.getByTestId('home-assistant-panel-chips').querySelectorAll('button'),
        ).toHaveLength(chips.length);
    });

    it('shows no row without tiles in the data', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await screen.findByTestId('home-assistant-panel-chips');
        expect(screen.queryByTestId('home-assistant-tiles')).toBeNull();
    });

    it('scrolls sideways like the chips row, and is gone once a question is asked', async () => {
        render(HomeAssistantBox, { data: withTiles });
        await fireEvent.click(slotInput());
        const group = await row();
        // dragScroll marks the edges (no layout here: nothing overflows, so no mark).
        expect(group.classList.contains('tiles')).toBe(true);
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me', hidden: false }));
        await waitFor(() => expect(sent).toHaveLength(1));
        await waitFor(() => expect(screen.queryByTestId('home-assistant-tiles')).toBeNull());
    });
});

describe('curated list row on the first screen', () => {
    const poster = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
        kind: 'list' as const,
        movie: {
            externalIds: { internal: id },
            title,
            mediaType: 'movie' as const,
            overview: '',
            genres: [],
            isAvailable: true,
            canRequest: false,
            actionUrl: `/watch/${id}`,
            actionType: 'watch' as const,
            ...extra,
        },
    });
    const requestable = poster('', 'Lantern Bay', {
        externalIds: { tmdb: '4242' },
        isAvailable: false,
        canRequest: true,
        actionUrl: 'https://requests.example/movie/4242',
        actionType: 'request' as const,
    });
    const listRow = {
        id: 'harbour-plus',
        name: 'Harbour Plus',
        tiles: [
            poster('m-1', 'Seashell Winter'),
            poster('m-2', 'Glass Orchard', { mediaType: 'series' }),
            requestable,
            poster('m-4', 'Copper Meadow'),
            poster('m-5', 'Pale Lantern'),
        ],
    };
    const withRow: HomeAssistantData = {
        chatbotName: 'Lumi',
        chips: [
            { kind: 'history', template: 'list_new', title: 'Harbour Plus' },
            { kind: 'fixed', key: 'surprise_me' },
        ],
        listRow,
    };
    const row = () => screen.findByTestId('home-assistant-list-row');

    it('shows the list name as heading and one poster per title', async () => {
        render(HomeAssistantBox, { data: withRow });
        await fireEvent.click(slotInput());
        const group = await row();
        expect(screen.getByTestId('home-assistant-list-row-heading').textContent).toBe(
            'Harbour Plus',
        );
        const tiles = [...group.querySelectorAll('button.tile')];
        expect(tiles.map((tile) => tile.querySelector('.title')?.textContent)).toEqual([
            'Seashell Winter',
            'Glass Orchard',
            'Lantern Bay',
            'Copper Meadow',
            'Pale Lantern',
        ]);
    });

    it('says Movie or Series under each poster, and marks a requestable one with a badge', async () => {
        render(HomeAssistantBox, { data: withRow });
        await fireEvent.click(slotInput());
        const tiles = [...(await row()).querySelectorAll('button.tile')];
        expect(tiles.map((tile) => tile.querySelector('.line')?.textContent)).toEqual([
            'Movie',
            'Series',
            'Movie · Request',
            'Movie',
            'Movie',
        ]);
        expect(tiles[2].querySelector('.badge')?.textContent).toBe('Movie · Request');
        expect(tiles[2].getAttribute('aria-label')).toBe('Lantern Bay, Movie · Request');
        expect(tiles.filter((tile) => tile.querySelector('.badge'))).toHaveLength(1);
    });

    it('opens the details of a poster on top of the box, never the player', async () => {
        const { openMediaModal, handleRequestAction } = await import('$lib/utils/modal-utils');
        vi.mocked(openMediaModal).mockClear();
        vi.mocked(handleRequestAction).mockClear();
        render(HomeAssistantBox, { data: withRow });
        await fireEvent.click(slotInput());
        const tiles = (await row()).querySelectorAll('button.tile');
        await fireEvent.click(tiles[0]);
        await fireEvent.click(tiles[2]);
        expect(vi.mocked(openMediaModal).mock.calls.map((call) => call[0].title)).toEqual([
            'Seashell Winter',
            'Lantern Bay',
        ]);
        expect(navigateToWatch).not.toHaveBeenCalled();
        expect(handleRequestAction).not.toHaveBeenCalled();
        // The box stays open under the details: closing them comes back to it.
        expect(screen.getByTestId('home-assistant-panel')).toBeTruthy();
    });

    it('shows no row for fewer than two posters, and none when the data has no row', async () => {
        render(HomeAssistantBox, {
            data: { ...withRow, listRow: { ...listRow, tiles: [listRow.tiles[0]] } },
        });
        await fireEvent.click(slotInput());
        await screen.findByTestId('home-assistant-panel-chips');
        expect(screen.queryByTestId('home-assistant-list-row')).toBeNull();
        cleanup();
        render(HomeAssistantBox, { data: { ...withRow, listRow: null } });
        await fireEvent.click(slotInput());
        await screen.findByTestId('home-assistant-panel-chips');
        expect(screen.queryByTestId('home-assistant-list-row')).toBeNull();
    });

    it('is hidden while a lookup is typed', async () => {
        searchLibrary.mockResolvedValue({ data: { items: [result('Quillon')] }, error: null });
        render(HomeAssistantBox, { data: withRow });
        await fireEvent.click(slotInput());
        await row();
        const panel = await screen.findByTestId('home-assistant-panel');
        await fireEvent.input(panel.querySelector('textarea') as HTMLTextAreaElement, {
            target: { value: 'Quillon' },
        });
        await screen.findAllByRole('option');
        expect(screen.queryByTestId('home-assistant-list-row')).toBeNull();
    });

    it('is gone once a question is asked', async () => {
        render(HomeAssistantBox, { data: withRow });
        await fireEvent.click(slotInput());
        await row();
        await fireEvent.click(
            within(screen.getByTestId('home-assistant-panel-chips')).getByRole('button', {
                name: 'Surprise me',
            }),
        );
        await waitFor(() => expect(sent).toHaveLength(1));
        await waitFor(() => expect(screen.queryByTestId('home-assistant-list-row')).toBeNull());
    });

    it('asks "What\'s new in <list>?" when its chip is clicked', async () => {
        render(HomeAssistantBox, { data: withRow });
        await fireEvent.click(slotInput());
        await row();
        const chip = within(screen.getByTestId('home-assistant-panel-chips')).getByRole('button', {
            name: "What's new in Harbour Plus?",
        });
        await fireEvent.click(chip);
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0].payload.message).toBe("What's new in Harbour Plus?");
    });

    describe('on a phone', () => {
        const original = window.innerWidth;
        beforeEach(() =>
            Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 }),
        );
        afterEach(() =>
            Object.defineProperty(window, 'innerWidth', { configurable: true, value: original }),
        );

        it('shows every poster: the row scrolls sideways', async () => {
            render(HomeAssistantBox, { data: withRow });
            await fireEvent.click(slotInput());
            expect((await row()).querySelectorAll('button.tile')).toHaveLength(5);
        });
    });
});

describe('curated list row switcher', () => {
    const movie = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
        externalIds: { internal: id },
        title,
        mediaType: 'movie' as const,
        overview: '',
        genres: [],
        isAvailable: true,
        canRequest: false,
        actionUrl: `/watch/${id}`,
        actionType: 'watch' as const,
        ...extra,
    });
    const tile = (
        id: string,
        title: string,
        extra: Record<string, unknown> = {},
        source?: string,
    ) => ({
        kind: 'list' as const,
        movie: movie(id, title, extra),
        ...(source ? { source } : {}),
    });
    const harbour = [
        tile('h-1', 'Seashell Winter'),
        tile('h-2', 'Glass Orchard'),
        tile('h-3', 'Copper Meadow'),
    ];
    const lantern = [
        tile('l-1', 'Pale Lantern'),
        tile('l-2', 'Reed Season'),
        tile('l-3', 'Fog Choir'),
    ];
    const blend = [
        tile('h-1', 'Seashell Winter', {}, 'Harbour Plus'),
        tile('l-1', 'Pale Lantern', { mediaType: 'series' }, 'Lantern'),
        tile(
            '',
            'Quiet Bridge',
            {
                externalIds: { tmdb: '9' },
                isAvailable: false,
                canRequest: true,
                actionType: 'request',
            },
            'Lantern',
        ),
    ];
    const withChoices: HomeAssistantData = {
        chatbotName: 'Lumi',
        chips: [
            { kind: 'history', template: 'list_new', title: 'Harbour Plus' },
            { kind: 'fixed', key: 'surprise_me' },
        ],
        listRow: {
            id: 'harbour',
            name: 'Harbour Plus',
            tiles: harbour,
            choices: [
                { id: 'mixed', name: 'Mixed' },
                { id: 'harbour', name: 'Harbour Plus' },
                { id: 'lantern', name: 'Lantern' },
            ],
        },
    };
    const answers: Record<string, unknown> = {
        lantern: { id: 'lantern', name: 'Lantern', tiles: lantern },
        mixed: { id: 'mixed', name: 'Mixed', tiles: blend },
    };
    const open = async (dataIn: HomeAssistantData = withChoices) => {
        render(HomeAssistantBox, { data: dataIn });
        await fireEvent.click(slotInput());
        return screen.findByTestId('home-assistant-list-row');
    };
    const titles = () =>
        [
            ...screen.getByTestId('home-assistant-list-row').querySelectorAll('button.tile .title'),
        ].map((el) => el.textContent);
    const tab = (name: string) => screen.getByRole('tab', { name });
    const chipTexts = () =>
        [...within(screen.getByTestId('home-assistant-panel-chips')).getAllByRole('button')].map(
            (el) => el.textContent?.trim(),
        );

    beforeEach(() => {
        getHomeListRow.mockReset().mockImplementation(async (id: string) => ({
            data: answers[id],
            error: null,
        }));
    });

    it('shows pills (blend first) only with two or more choices, the day pick selected', async () => {
        await open();
        const tabs = screen.getAllByRole('tab');
        expect(tabs.map((t) => t.textContent?.trim())).toEqual([
            'Mixed',
            'Harbour Plus',
            'Lantern',
        ]);
        expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual([
            'false',
            'true',
            'false',
        ]);
        expect(screen.getByRole('tablist')).toBeTruthy();
        // The row is the tab panel, named by the selected tab.
        const panel = screen.getByRole('tabpanel');
        expect(panel.getAttribute('aria-labelledby')).toBe(tab('Harbour Plus').id);
        expect(titles()).toEqual(['Seashell Winter', 'Glass Orchard', 'Copper Meadow']);
        // The plain heading gives way to the pills.
        expect(screen.queryByTestId('home-assistant-list-row-heading')).toBeNull();
    });

    it('keeps the plain heading with one choice or without choices', async () => {
        await open({
            ...withChoices,
            listRow: {
                ...withChoices.listRow!,
                choices: [{ id: 'harbour', name: 'Harbour Plus' }],
            },
        });
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.getByTestId('home-assistant-list-row-heading').textContent).toBe(
            'Harbour Plus',
        );
        cleanup();
        await open({ ...withChoices, listRow: { ...withChoices.listRow!, choices: undefined } });
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.getByTestId('home-assistant-list-row-heading').textContent).toBe(
            'Harbour Plus',
        );
    });

    it('fetches a pill once, swaps the posters and serves a reselection from the cache', async () => {
        await open();
        await fireEvent.click(tab('Lantern'));
        await waitFor(() => expect(titles()).toEqual(['Pale Lantern', 'Reed Season', 'Fog Choir']));
        expect(getHomeListRow).toHaveBeenCalledTimes(1);
        expect(getHomeListRow).toHaveBeenCalledWith('lantern');
        expect(tab('Lantern').getAttribute('aria-selected')).toBe('true');
        // Back to the first pill: it came with the page, no request.
        await fireEvent.click(tab('Harbour Plus'));
        expect(titles()).toEqual(['Seashell Winter', 'Glass Orchard', 'Copper Meadow']);
        // And Lantern again: cached.
        await fireEvent.click(tab('Lantern'));
        expect(titles()).toEqual(['Pale Lantern', 'Reed Season', 'Fog Choir']);
        expect(getHomeListRow).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(
            tab('Lantern').id,
        );
    });

    it('keeps the old posters and the row height while a pill loads, then swaps', async () => {
        let resolve!: (value: unknown) => void;
        getHomeListRow.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
        await open();
        await fireEvent.click(tab('Lantern'));
        const panel = screen.getByTestId('home-assistant-list-row');
        expect(panel.getAttribute('aria-busy')).toBe('true');
        expect(panel.getAttribute('data-loading')).toBe('true');
        expect(titles()).toEqual(['Seashell Winter', 'Glass Orchard', 'Copper Meadow']);
        expect(panel.style.minHeight).toBe('12rem');
        resolve({ data: answers.lantern, error: null });
        await waitFor(() => expect(titles()).toEqual(['Pale Lantern', 'Reed Season', 'Fog Choir']));
        expect(panel.getAttribute('aria-busy')).toBeNull();
        expect(panel.style.minHeight).toBe('12rem');
    });

    it('keeps the old row and selection when the fetch fails, and tries again on the next click', async () => {
        getHomeListRow.mockResolvedValueOnce({ data: null, error: 'boom' });
        await open();
        await fireEvent.click(tab('Lantern'));
        await waitFor(() => expect(getHomeListRow).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(tab('Harbour Plus').getAttribute('aria-selected')).toBe('true'));
        expect(titles()).toEqual(['Seashell Winter', 'Glass Orchard', 'Copper Meadow']);
        expect(screen.getByTestId('home-assistant-list-row').getAttribute('aria-busy')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        await fireEvent.click(tab('Lantern'));
        await waitFor(() => expect(titles()).toEqual(['Pale Lantern', 'Reed Season', 'Fog Choir']));
        // A thrown request is the same.
        getHomeListRow.mockRejectedValueOnce(new Error('offline'));
        await fireEvent.click(tab('Mixed'));
        await waitFor(() => expect(tab('Lantern').getAttribute('aria-selected')).toBe('true'));
        expect(titles()).toEqual(['Pale Lantern', 'Reed Season', 'Fog Choir']);
    });

    it('moves the selection with the arrow keys, Home and End, wrapping around', async () => {
        await open();
        const harbourTab = tab('Harbour Plus');
        harbourTab.focus();
        await fireEvent.keyDown(harbourTab, { key: 'ArrowRight' });
        await waitFor(() => expect(tab('Lantern').getAttribute('aria-selected')).toBe('true'));
        expect(document.activeElement).toBe(tab('Lantern'));
        await fireEvent.keyDown(tab('Lantern'), { key: 'ArrowRight' });
        await waitFor(() => expect(tab('Mixed').getAttribute('aria-selected')).toBe('true'));
        expect(document.activeElement).toBe(tab('Mixed'));
        await fireEvent.keyDown(tab('Mixed'), { key: 'ArrowLeft' });
        await waitFor(() => expect(tab('Lantern').getAttribute('aria-selected')).toBe('true'));
        await fireEvent.keyDown(tab('Lantern'), { key: 'Home' });
        await waitFor(() => expect(tab('Mixed').getAttribute('aria-selected')).toBe('true'));
        await fireEvent.keyDown(tab('Mixed'), { key: 'End' });
        await waitFor(() => expect(tab('Lantern').getAttribute('aria-selected')).toBe('true'));
        // Only the selected pill is a tab stop.
        expect(screen.getAllByRole('tab').map((t) => t.getAttribute('tabindex'))).toEqual([
            '-1',
            '-1',
            '0',
        ]);
    });

    it('follows the selected pill in the "What\'s new in …?" chip, and uses the generic chip for Mixed', async () => {
        await open();
        expect(chipTexts()).toContain("What's new in Harbour Plus?");
        await fireEvent.click(tab('Lantern'));
        await waitFor(() => expect(chipTexts()).toContain("What's new in Lantern?"));
        expect(chipTexts()).not.toContain("What's new in Harbour Plus?");
        await fireEvent.click(tab('Mixed'));
        await waitFor(() => expect(chipTexts()).toContain("What's new for me?"));
        expect(chipTexts().some((text) => text?.includes('Mixed'))).toBe(false);
        expect(chipTexts().some((text) => text?.startsWith("What's new in"))).toBe(false);
        // Back on a service: its own chip again.
        await fireEvent.click(tab('Harbour Plus'));
        await waitFor(() => expect(chipTexts()).toContain("What's new in Harbour Plus?"));
        // And clicking the chip asks exactly that.
        await fireEvent.click(
            within(screen.getByTestId('home-assistant-panel-chips')).getByRole('button', {
                name: "What's new in Harbour Plus?",
            }),
        );
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0].payload.message).toBe("What's new in Harbour Plus?");
    });

    it('names each source in the blend: "Series · <service>", plus Request when requestable', async () => {
        await open();
        await fireEvent.click(tab('Mixed'));
        await waitFor(() =>
            expect(titles()).toEqual(['Seashell Winter', 'Pale Lantern', 'Quiet Bridge']),
        );
        const lines = [
            ...screen.getByTestId('home-assistant-list-row').querySelectorAll('button.tile'),
        ].map((el) => el.querySelector('.line')?.textContent?.trim());
        expect(lines).toEqual([
            'Movie · Harbour Plus',
            'Series · Lantern',
            'Movie · Lantern · Request',
        ]);
        // A single service does not name itself on every poster.
        await fireEvent.click(tab('Lantern'));
        await waitFor(() => expect(titles()).toEqual(['Pale Lantern', 'Reed Season', 'Fog Choir']));
        expect(
            [...screen.getByTestId('home-assistant-list-row').querySelectorAll('.line')].map((el) =>
                el.textContent?.trim(),
            ),
        ).toEqual(['Movie', 'Movie', 'Movie']);
    });

    it('starts from the day pick again when the box is reopened', async () => {
        await open();
        await fireEvent.click(tab('Lantern'));
        await waitFor(() => expect(titles()[0]).toBe('Pale Lantern'));
        // Close with Escape, then open again.
        await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await waitFor(() => expect(layer()).toBeNull());
        await fireEvent.click(slotInput());
        await screen.findByTestId('home-assistant-list-row');
        expect(tab('Harbour Plus').getAttribute('aria-selected')).toBe('true');
        expect(titles()).toEqual(['Seashell Winter', 'Glass Orchard', 'Copper Meadow']);
    });

    it('hands focus back to the input after a click, but not after a key press', async () => {
        await open();
        const input = (await screen.findByTestId('home-assistant-panel')).querySelector(
            'textarea',
        ) as HTMLTextAreaElement;
        await fireEvent.click(tab('Lantern'), { detail: 1 });
        await waitFor(() => expect(document.activeElement).toBe(input));
        const lanternTab = tab('Lantern');
        lanternTab.focus();
        await fireEvent.keyDown(lanternTab, { key: 'ArrowLeft' });
        await waitFor(() => expect(tab('Harbour Plus').getAttribute('aria-selected')).toBe('true'));
        expect(document.activeElement).toBe(tab('Harbour Plus'));
    });
});

describe('recent searches, compact', () => {
    it('lists five at most and keeps Clear', async () => {
        localStorage.setItem(
            'lumastra:recent-searches:v1',
            JSON.stringify(['One A', 'Two B', 'Three C', 'Four D', 'Five E', 'Six F', 'Seven G']),
        );
        try {
            render(HomeAssistantBox, { data });
            await fireEvent.click(slotInput());
            const recent = await screen.findByTestId('home-assistant-recent');
            expect(recent.querySelectorAll('.recent-item')).toHaveLength(5);
            expect(recent.textContent).not.toContain('Six F');
            await fireEvent.click(within(recent).getByRole('button', { name: 'Clear' }));
            await waitFor(() => expect(screen.queryByTestId('home-assistant-recent')).toBeNull());
        } finally {
            localStorage.removeItem('lumastra:recent-searches:v1');
        }
    });
});

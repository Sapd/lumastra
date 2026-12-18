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
        sendAssistantMessage: (...a: unknown[]) => sendAssistantMessage(...a),
        confirmAssistantAction: (id: string) => confirmAssistantAction(id),
        cancelAssistantAction: vi.fn(async () => ({ data: { cancelled: true } })),
    };
});

const searchLibrary = vi.fn();
const getSeriesSeasons = vi.fn();
const getSeriesEpisodes = vi.fn();
vi.mock('$lib/api/content', () => ({
    search: (...a: unknown[]) => searchLibrary(...a),
    getSeriesSeasons: (...a: unknown[]) => getSeriesSeasons(...a),
    getSeriesEpisodes: (...a: unknown[]) => getSeriesEpisodes(...a),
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

    it('offers the homepage chips again under a settled answer, minus what was asked', async () => {
        await ask();
        expect(screen.queryByTestId('home-assistant-thread-chips')).toBeNull();
        sent[0].handlers.onUi?.({ type: 'followups', chips: ['A short film tonight'] });
        await answer(0, 'x');
        const row = await screen.findByTestId('home-assistant-thread-chips');
        const labels = [...row.querySelectorAll('button')].map((b) => b.textContent?.trim());
        // "Surprise me" was the question, "A short film tonight" is already a follow-up.
        expect(labels).not.toContain('Surprise me');
        expect(labels).not.toContain('A short film tonight');
        expect(labels).toHaveLength(1);
        await fireEvent.click(row.querySelector('button')!);
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].payload.origin).toBe('chip');
        // While the next answer is on its way the row is gone.
        expect(screen.queryByTestId('home-assistant-thread-chips')).toBeNull();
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
        ...screen.getByTestId('home-assistant-strip').querySelectorAll('[role="option"]'),
    ];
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

    it('shows a results strip above the input for a lookup, without hiding the conversation', async () => {
        const input = await talk();
        searchLibrary.mockResolvedValue(dune());
        await fireEvent.input(input, { target: { value: 'dune' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        expect(screen.getByRole('dialog').textContent).toContain('An answer.');
        expect(screen.queryByTestId('home-assistant-search')).toBeNull();
        expect(searchLibrary).toHaveBeenCalledWith('dune', expect.anything());
    });

    it('does not search a sentence or a question during a conversation', async () => {
        const input = await talk();
        searchLibrary.mockClear();
        await fireEvent.input(input, { target: { value: 'why is that one so long?' } });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(searchLibrary).not.toHaveBeenCalled();
        expect(screen.queryByTestId('home-assistant-strip')).toBeNull();
    });

    it('picks a strip row with the arrows and opens it with Enter', async () => {
        const input = await talk();
        searchLibrary.mockResolvedValue(dune());
        await fireEvent.input(input, { target: { value: 'dune' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        await fireEvent.keyDown(input, { key: 'ArrowDown' });
        await fireEvent.keyDown(input, { key: 'ArrowDown' });
        expect(input.getAttribute('aria-activedescendant')).toBe('home-assistant-strip-results-1');
        await fireEvent.keyDown(input, { key: 'Enter' });
        expect(openHandler).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Dune Two' }),
            expect.anything(),
        );
        expect(sent).toHaveLength(1);
    });

    it('Enter without a picked row still sends the text as a follow-up', async () => {
        const input = await talk();
        searchLibrary.mockResolvedValue(dune());
        await fireEvent.input(input, { target: { value: 'dune' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        await fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].payload).toMatchObject({ message: 'dune' });
    });

    it('hides the strip on Escape (the modal stays) and when the draft is cleared', async () => {
        const input = await talk();
        searchLibrary.mockResolvedValue(dune());
        await fireEvent.input(input, { target: { value: 'dune' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        await fireEvent.keyDown(input, { key: 'Escape' });
        expect(screen.queryByTestId('home-assistant-strip')).toBeNull();
        expect(screen.queryByRole('dialog')).not.toBeNull();
        await fireEvent.input(input, { target: { value: 'dunes' } });
        await waitFor(() => expect(rows()).toHaveLength(2));
        await fireEvent.input(input, { target: { value: '' } });
        await waitFor(() => expect(screen.queryByTestId('home-assistant-strip')).toBeNull());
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

    it('starts over with a two-step confirm, and stores the history cutoff', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        await answer(0, 'Here is one.');

        await fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
        expect(screen.getByText('Start over?')).toBeTruthy();
        // Nothing is cleared by the first click.
        expect(screen.getByRole('dialog').textContent).toContain('Here is one.');
        expect(localStorage.getItem(CUTOFF_KEY)).toBeNull();

        // Cancel keeps everything.
        await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByText('Start over?')).toBeNull();
        expect(screen.getByRole('dialog').textContent).toContain('Here is one.');

        await fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
        await fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
        await waitFor(() =>
            expect(screen.getByRole('dialog').textContent).not.toContain('Here is one.'),
        );
        expect(Number.isNaN(Date.parse(localStorage.getItem(CUTOFF_KEY)!))).toBe(false);
        // The empty state is back, and the next question carries no history.
        expect(screen.getByTestId('home-assistant-panel-chips')).toBeTruthy();
        await fireEvent.click(
            screen.getByTestId('home-assistant-panel-chips').querySelectorAll('button')[1],
        );
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].payload).toMatchObject({ message: 'A short film tonight' });
        expect(sent[1].payload.history).toEqual([]);
    });

    it('Escape cancels the confirm first and closes the modal on the second press', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        await answer(0, 'Here is one.');
        await fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
        await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        expect(screen.queryByText('Start over?')).toBeNull();
        expect(layer()).not.toBeNull();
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
        await fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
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

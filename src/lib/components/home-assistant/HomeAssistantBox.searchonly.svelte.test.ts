// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/**
 * The homepage box in search-only mode (`mode: 'search'`: the assistant is off,
 * the provider is not answering, or the profile is age-restricted): the library
 * search works as ever, and nothing ever reaches the assistant. Example titles
 * are invented.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$app/stores', () => ({ page: pageStore }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/stores/watch-navigation', () => ({ navigateToWatch: vi.fn() }));
vi.mock('$lib/utils/modal-utils', () => ({
    openMediaModal: vi.fn(),
    handleRequestAction: vi.fn(),
}));

const sendStream = vi.fn();
const sendMessage = vi.fn();
const getHistory = vi.fn();
const getHomeListRow = vi.fn();
vi.mock('$lib/api/ai', async (importOriginal) => {
    const actual = await importOriginal<typeof import('$lib/api/ai')>();
    return {
        ...actual,
        sendAssistantMessageStream: (...a: unknown[]) => sendStream(...a),
        sendAssistantMessage: (...a: unknown[]) => sendMessage(...a),
        getAssistantHistory: (...a: unknown[]) => getHistory(...a),
        getHomeListRow: (...a: unknown[]) => getHomeListRow(...a),
    };
});

const searchLibrary = vi.fn();
const getSeriesWatchMarker = vi.fn();
const getSeriesProgressSummary = vi.fn();
const getAvailableCategories = vi.fn();
vi.mock('$lib/api/content', () => ({
    search: (...a: unknown[]) => searchLibrary(...a),
    getSeriesSeasons: vi.fn(),
    getSeriesEpisodes: vi.fn(),
    getAvailableCategories: (...a: unknown[]) => getAvailableCategories(...a),
    getSeriesWatchMarker: (...a: unknown[]) => getSeriesWatchMarker(...a),
    getSeriesProgressSummary: (...a: unknown[]) => getSeriesProgressSummary(...a),
    getMovieStatus: vi.fn(),
}));
vi.mock('$lib/api/user', () => ({
    getSearchPreference: vi.fn(async () => ({ data: { fulltextSearch: false } })),
    updateSearchPreference: vi.fn(),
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

// Chips and a name in the data: a search-only box must ignore them.
const data: HomeAssistantData = {
    mode: 'search',
    chatbotName: 'Lumi',
    chips: [{ kind: 'fixed', key: 'surprise_me' }],
};

function item(title: string, type: 'series' | 'movie' = 'series') {
    return {
        id: `h-${title}`,
        catalogId: `c-${title}`,
        type,
        ids: {},
        title,
        images: {},
        availability: { isAvailable: true, hasFile: true, canRequest: false },
    };
}

const slotInput = () =>
    screen.getByTestId('home-assistant-slot').querySelector('textarea') as HTMLTextAreaElement;

async function openPanel() {
    const view = render(HomeAssistantBox, { data });
    await fireEvent.click(slotInput());
    const panel = await screen.findByRole('dialog');
    return { view, panel, input: panel.querySelector('textarea') as HTMLTextAreaElement };
}

async function typeInPanel(text: string) {
    const opened = await openPanel();
    await fireEvent.input(opened.input, { target: { value: text } });
    return opened.input;
}

const nothingReachedTheAssistant = () => {
    expect(sendStream).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(getHistory).not.toHaveBeenCalled();
    expect(getHomeListRow).not.toHaveBeenCalled();
};

beforeEach(() => {
    sendStream.mockReset().mockImplementation(() => new Promise(() => {}));
    sendMessage.mockReset();
    getHistory.mockReset().mockResolvedValue({ data: { messages: [] }, error: null });
    getHomeListRow.mockReset();
    openHandler.mockReset();
    searchLibrary.mockReset().mockResolvedValue({ data: { items: [] }, error: null });
    getSeriesWatchMarker.mockReset();
    getSeriesProgressSummary.mockReset();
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
});
afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.useRealTimers();
});

describe('the closed slot', () => {
    it('is a search field: no suggestion chips, no assistant wording', () => {
        render(HomeAssistantBox, { data });
        expect(screen.queryByRole('group', { name: 'Suggestions' })).toBeNull();
        expect(slotInput().getAttribute('placeholder')).toBe('Search your library…');
        expect(screen.getByTestId('home-assistant-slot').textContent).not.toContain('Lumi');
        expect(screen.getAllByLabelText('Search')).toContain(slotInput());
        expect(screen.queryByText(/Search or ask/)).toBeNull();
    });
});

describe('the open panel', () => {
    it('is titled Search and says nothing about asking', async () => {
        const { panel, input } = await openPanel();
        expect(panel.getAttribute('aria-label')).toBe('Search');
        expect(input.getAttribute('placeholder')).toBe('Search your library…');
        expect(panel.textContent).toContain('Type to search your library.');
        expect(panel.textContent).not.toContain('Lumi');
        expect(panel.textContent).not.toMatch(/ask|chat|conversation/i);
        expect(screen.queryByTestId('home-assistant-greeting')).toBeNull();
        expect(screen.queryByTestId('home-assistant-panel-chips')).toBeNull();
        expect(screen.queryByTestId('home-assistant-continue-earlier')).toBeNull();
        // The tips still show while nothing is typed.
        expect(screen.getByTestId('home-assistant-hints')).toBeTruthy();
    });

    it('never fetches the conversation history', async () => {
        await openPanel();
        await new Promise((resolve) => setTimeout(resolve, 20));
        nothingReachedTheAssistant();
    });
});

describe('searching', () => {
    it('shows the library results with filters and no assistant parts', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour'), item('Quillon Lights', 'movie')] },
            error: null,
        });
        await typeInPanel('Quillon');
        const list = await screen.findByTestId('home-assistant-results');
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(2);
        expect(screen.getByTestId('home-assistant-filters')).toBeTruthy();
        // Questions about the top result would send the assistant a message.
        expect(screen.queryByTestId('home-assistant-questions')).toBeNull();
        expect(screen.queryByTestId('home-assistant-quick')).toBeNull();
        expect(screen.getByTestId('home-assistant-search').textContent).toContain(
            'Enter opens the first result',
        );
        nothingReachedTheAssistant();
    });

    it('says nothing matches without offering to ask', async () => {
        await typeInPanel('Zzzyx');
        const none = await screen.findByTestId('home-assistant-no-results');
        expect(none.textContent).toBe('Nothing in your library matches.');
    });

    it('never starts the quick answer, even for a sentence', async () => {
        vi.useFakeTimers();
        render(HomeAssistantBox, { data });
        await fireEvent.click(slotInput());
        await vi.advanceTimersByTimeAsync(0);
        const input = screen
            .getByTestId('home-assistant-panel')
            .querySelector('textarea') as HTMLTextAreaElement;
        await fireEvent.input(input, { target: { value: 'wann läuft Quillon Harbour' } });
        await vi.advanceTimersByTimeAsync(5000);
        expect(searchLibrary).toHaveBeenCalled();
        expect(screen.queryByTestId('home-assistant-quick')).toBeNull();
        nothingReachedTheAssistant();
    });

    it('still opens the picked row with Enter', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour'), item('Quillon Lights', 'movie')] },
            error: null,
        });
        const input = await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        await fireEvent.keyDown(input, { key: 'ArrowDown' });
        await fireEvent.keyDown(input, { key: 'ArrowDown' });
        await fireEvent.keyDown(input, { key: 'Enter' });
        expect(openHandler).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Quillon Lights' }),
            expect.anything(),
        );
        nothingReachedTheAssistant();
    });
});

describe('Enter with no row picked', () => {
    it('opens the first result and sends nothing', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour'), item('Quillon Lights', 'movie')] },
            error: null,
        });
        const input = await typeInPanel('Quillon');
        await screen.findByTestId('home-assistant-results');
        await fireEvent.keyDown(input, { key: 'Enter' });
        expect(openHandler).toHaveBeenCalledTimes(1);
        expect(openHandler).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Quillon Harbour' }),
            expect.anything(),
        );
        nothingReachedTheAssistant();
    });

    it('does nothing when there is no result, and keeps the panel and the text', async () => {
        const input = await typeInPanel('Zzzyx');
        await screen.findByTestId('home-assistant-no-results');
        await fireEvent.keyDown(input, { key: 'Enter' });
        expect(openHandler).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeTruthy();
        expect(input.value).toBe('Zzzyx');
        nothingReachedTheAssistant();
    });

    it('does nothing before the results for this text are in', async () => {
        searchLibrary.mockReturnValue(new Promise(() => {}));
        const input = await typeInPanel('Quillon');
        await fireEvent.keyDown(input, { key: 'Enter' });
        expect(openHandler).not.toHaveBeenCalled();
        nothingReachedTheAssistant();
    });

    it('the send button does the same', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour')] },
            error: null,
        });
        const { panel } = await openPanel();
        const input = panel.querySelector('textarea') as HTMLTextAreaElement;
        await fireEvent.input(input, { target: { value: 'Quillon' } });
        await screen.findByTestId('home-assistant-results');
        await fireEvent.click(panel.querySelector('button[type="submit"]') as HTMLButtonElement);
        expect(openHandler).toHaveBeenCalledTimes(1);
        nothingReachedTheAssistant();
    });

    it('in the closed slot only opens the panel', async () => {
        render(HomeAssistantBox, { data });
        await fireEvent.input(slotInput(), { target: { value: 'Quillon' } });
        await screen.findByRole('dialog');
        await fireEvent.keyDown(slotInput(), { key: 'Enter' });
        expect(openHandler).not.toHaveBeenCalled();
        nothingReachedTheAssistant();
    });
});

describe('the status line of a bare title', () => {
    it('opens the title instead of asking about it', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour')] },
            error: null,
        });
        getSeriesWatchMarker.mockResolvedValue({
            data: {
                state: 'in_progress',
                episode: { id: 'e1', seasonNumber: 3, episodeNumber: 5, title: 'x', orderKey: 1 },
            },
            error: null,
        });
        getSeriesProgressSummary.mockResolvedValue({
            data: {
                totalSeasons: 4,
                totalEpisodes: 46,
                watchedEpisodes: 30,
                completionStatus: 'in_progress',
            },
            error: null,
        });
        await typeInPanel('Quillon Harbour');
        const status = await screen.findByTestId('home-assistant-status');
        await fireEvent.click(status);
        await waitFor(() =>
            expect(openHandler).toHaveBeenCalledWith(
                expect.objectContaining({ title: 'Quillon Harbour' }),
                expect.anything(),
            ),
        );
        nothingReachedTheAssistant();
    });
});

describe('entry points that would ask', () => {
    it('a question handed to openAssistant opens the box and sends nothing', async () => {
        const { component } = render(HomeAssistantBox, { data });
        await component.openAssistant('what is new?');
        await screen.findByRole('dialog');
        nothingReachedTheAssistant();
    });

    it('openSearch still fills the draft and shows its results', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour')] },
            error: null,
        });
        const { component } = render(HomeAssistantBox, { data });
        await component.openSearch('Quillon');
        await screen.findByTestId('home-assistant-results');
        nothingReachedTheAssistant();
    });
});

describe('the full box is unchanged', () => {
    it('asks on Enter when mode is full', async () => {
        render(HomeAssistantBox, { data: { ...data, mode: 'full' } });
        await fireEvent.click(slotInput());
        const panel = await screen.findByRole('dialog');
        const input = panel.querySelector('textarea') as HTMLTextAreaElement;
        await fireEvent.input(input, { target: { value: 'Quillon' } });
        await fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(sendStream).toHaveBeenCalledTimes(1));
    });
});

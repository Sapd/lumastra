// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/**
 * The status line under the question chips for a bare title: where the user
 * stands in a series, what they did with a movie. Example titles are invented.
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
vi.mock('$lib/api/ai', async (importOriginal) => {
    const actual = await importOriginal<typeof import('$lib/api/ai')>();
    return {
        ...actual,
        sendAssistantMessageStream: (...a: unknown[]) => sendStream(...a),
        getAssistantHistory: vi.fn(async () => ({ data: { messages: [] }, error: null })),
        getHomeListRow: vi.fn(),
    };
});

const searchLibrary = vi.fn();
const getSeriesWatchMarker = vi.fn();
const getSeriesProgressSummary = vi.fn();
const getMovieStatus = vi.fn();
const getAvailableCategories = vi.fn();
vi.mock('$lib/api/content', () => ({
    search: (...a: unknown[]) => searchLibrary(...a),
    getSeriesSeasons: vi.fn(),
    getSeriesEpisodes: vi.fn(),
    getAvailableCategories: (...a: unknown[]) => getAvailableCategories(...a),
    getSeriesWatchMarker: (...a: unknown[]) => getSeriesWatchMarker(...a),
    getSeriesProgressSummary: (...a: unknown[]) => getSeriesProgressSummary(...a),
    getMovieStatus: (...a: unknown[]) => getMovieStatus(...a),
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

const data: HomeAssistantData = { chatbotName: 'Lumi', chips: [] };

function item(title: string, type: 'series' | 'movie', extra: Record<string, unknown> = {}) {
    return {
        id: `h-${title}`,
        catalogId: `c-${title}`,
        type,
        ids: {},
        title,
        images: {},
        availability: { isAvailable: true, hasFile: true, canRequest: false },
        ...extra,
    };
}

const progress = (extra: Record<string, unknown> = {}) => ({
    data: {
        totalSeasons: 4,
        totalEpisodes: 46,
        watchedEpisodes: 0,
        completionStatus: 'not_started',
        ...extra,
    },
    error: null,
});
const marker = (state: string, episode: { s: number; e: number } | null = null) => ({
    data: {
        state,
        episode: episode
            ? {
                  id: 'e1',
                  seasonNumber: episode.s,
                  episodeNumber: episode.e,
                  title: 'x',
                  orderKey: 1,
              }
            : null,
    },
    error: null,
});

async function typeInPanel(text: string) {
    render(HomeAssistantBox, { data });
    await fireEvent.click(screen.getByTestId('home-assistant-slot').querySelector('textarea')!);
    const panel = await screen.findByRole('dialog');
    const input = panel.querySelector('textarea') as HTMLTextAreaElement;
    await fireEvent.input(input, { target: { value: text } });
    return input;
}

beforeEach(() => {
    sendStream.mockReset().mockImplementation(() => new Promise(() => {}));
    openHandler.mockReset();
    searchLibrary.mockReset().mockResolvedValue({ data: { items: [] }, error: null });
    getSeriesWatchMarker.mockReset();
    getSeriesProgressSummary.mockReset();
    getMovieStatus.mockReset();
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
});

const line = () => screen.queryByTestId('home-assistant-status');

describe('status line for a bare title', () => {
    it('series in progress: where the user is and how many episodes are left', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour', 'series')] },
            error: null,
        });
        getSeriesWatchMarker.mockResolvedValue(marker('in_progress', { s: 3, e: 5 }));
        getSeriesProgressSummary.mockResolvedValue(
            progress({ watchedEpisodes: 30, completionStatus: 'in_progress' }),
        );
        await typeInPanel('Quillon Harbour');
        await waitFor(() =>
            expect(line()?.textContent?.trim()).toBe("You're at S3E5 · 16 episodes left"),
        );
        expect(getSeriesWatchMarker).toHaveBeenCalledTimes(1);
        expect(getSeriesWatchMarker).toHaveBeenCalledWith(
            'c-Quillon Harbour',
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
        // The model is not asked for a bare title.
        expect(sendStream).not.toHaveBeenCalled();
    });

    it('finished series', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour', 'series')] },
            error: null,
        });
        getSeriesWatchMarker.mockResolvedValue(marker('finished', { s: 4, e: 12 }));
        getSeriesProgressSummary.mockResolvedValue(
            progress({ watchedEpisodes: 46, completionStatus: 'completed' }),
        );
        await typeInPanel('Quillon Harbour');
        await waitFor(() => expect(line()?.textContent?.trim()).toBe('Finished'));
    });

    it('series not started: its size', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour', 'series')] },
            error: null,
        });
        getSeriesWatchMarker.mockResolvedValue(marker('not_started', { s: 1, e: 1 }));
        getSeriesProgressSummary.mockResolvedValue(progress());
        await typeInPanel('Quillon Harbour');
        await waitFor(() =>
            expect(line()?.textContent?.trim()).toBe('Not started · 4 seasons, 46 episodes'),
        );
    });

    it('clicking the series line asks the chip question', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour', 'series')] },
            error: null,
        });
        getSeriesWatchMarker.mockResolvedValue(marker('in_progress', { s: 3, e: 5 }));
        getSeriesProgressSummary.mockResolvedValue(progress({ watchedEpisodes: 45 }));
        await typeInPanel('Quillon Harbour');
        await fireEvent.click(await screen.findByTestId('home-assistant-status'));
        await waitFor(() => expect(sendStream).toHaveBeenCalledTimes(1));
        expect(sendStream.mock.calls[0][0]).toMatchObject({
            message: 'Where am I in Quillon Harbour?',
            origin: 'chip',
        });
    });

    it('movie watched: the month', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Lantern Road', 'movie')] },
            error: null,
        });
        getMovieStatus.mockResolvedValue({
            data: {
                durationMs: 112 * 60000,
                progress: {
                    positionMs: null,
                    durationMs: 112 * 60000,
                    fraction: 1,
                    finished: true,
                    updatedAt: '2025-03-14T20:00:00Z',
                },
            },
            error: null,
        });
        await typeInPanel('Lantern Road');
        await waitFor(() => expect(line()?.textContent?.trim()).toBe('Watched in March 2025'));
    });

    it('movie stopped midway: the resume point; unwatched: the runtime', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Lantern Road', 'movie')] },
            error: null,
        });
        getMovieStatus.mockResolvedValue({
            data: {
                durationMs: 112 * 60000,
                progress: {
                    positionMs: 72 * 60000,
                    durationMs: 112 * 60000,
                    fraction: 0.64,
                    finished: false,
                    updatedAt: null,
                },
            },
            error: null,
        });
        await typeInPanel('Lantern Road');
        await waitFor(() => expect(line()?.textContent?.trim()).toBe('Stopped at 1:12 of 1:52'));
        // Clicking opens the title.
        await fireEvent.click(line()!);
        expect(openHandler).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Lantern Road' }),
            expect.anything(),
        );
    });

    it('no line (and no request) for a title the library lacks', async () => {
        searchLibrary.mockResolvedValue({
            data: {
                items: [
                    item('Quillon Harbour', 'series', {
                        availability: { isAvailable: false, canRequest: true },
                    }),
                ],
            },
            error: null,
        });
        await typeInPanel('Quillon Harbour');
        await screen.findByTestId('home-assistant-results');
        await new Promise((r) => setTimeout(r, 400));
        expect(line()).toBeNull();
        expect(screen.queryByTestId('home-assistant-status-row')).toBeNull();
        expect(getSeriesWatchMarker).not.toHaveBeenCalled();
    });

    it('no line when the text is a question (the quick answer takes over)', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour', 'series')] },
            error: null,
        });
        await typeInPanel('Where am I in Quillon Harbour?');
        await screen.findByTestId('home-assistant-results');
        await new Promise((r) => setTimeout(r, 400));
        expect(line()).toBeNull();
        expect(getSeriesWatchMarker).not.toHaveBeenCalled();
    });

    it('no line when the lookups fail', async () => {
        searchLibrary.mockResolvedValue({
            data: { items: [item('Quillon Harbour', 'series')] },
            error: null,
        });
        getSeriesWatchMarker.mockResolvedValue({ data: null, error: 'Not found', status: 404 });
        getSeriesProgressSummary.mockResolvedValue({ data: null, error: 'Not found', status: 404 });
        await typeInPanel('Quillon Harbour');
        await waitFor(() => expect(getSeriesWatchMarker).toHaveBeenCalled());
        await new Promise((r) => setTimeout(r, 100));
        expect(line()).toBeNull();
    });

    it('aborts the request when the text changes', async () => {
        let signal: AbortSignal | undefined;
        searchLibrary.mockImplementation(async (query: string) => ({
            data: {
                items: [
                    item(
                        query.startsWith('Quillon') ? 'Quillon Harbour' : 'Lantern Road',
                        query.startsWith('Quillon') ? 'series' : 'movie',
                    ),
                ],
            },
            error: null,
        }));
        getSeriesWatchMarker.mockImplementation((_id: string, options: { signal: AbortSignal }) => {
            signal = options.signal;
            return new Promise(() => {});
        });
        getSeriesProgressSummary.mockImplementation(() => new Promise(() => {}));
        getMovieStatus.mockResolvedValue({ data: { durationMs: 112 * 60000 }, error: null });
        const input = await typeInPanel('Quillon Harbour');
        await waitFor(() => expect(signal).toBeDefined());
        expect(signal!.aborted).toBe(false);
        await fireEvent.input(input, { target: { value: 'Lantern Road' } });
        await waitFor(() => expect(signal!.aborted).toBe(true));
        await waitFor(() => expect(line()?.textContent).toContain('runtime'));
    });
});

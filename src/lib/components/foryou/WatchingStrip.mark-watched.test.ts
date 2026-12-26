// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

/** Marking a Continue Watching episode moves its card to the series' next episode, in place. */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readable } from 'svelte/store';

const { pageStore, getWatching, markWatched, toastError } = vi.hoisted(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { writable: makeStore } = require('svelte/store') as typeof import('svelte/store');
    return {
        pageStore: makeStore({
            data: {} as Record<string, unknown>,
            url: new URL('http://localhost/'),
        }),
        getWatching: vi.fn(),
        markWatched: vi.fn(),
        toastError: vi.fn(),
    };
});

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/stores', () => ({ page: pageStore, navigating: readable(null) }));
vi.mock('$app/navigation', () => ({
    goto: vi.fn(),
    beforeNavigate: vi.fn(),
    afterNavigate: vi.fn(),
}));
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$lib/api/for-you', () => ({
    getWatching,
    getNewEpisodes: vi.fn().mockResolvedValue({ data: { items: [] }, error: null }),
}));
vi.mock('$lib/api/user', () => ({ markWatched }));
vi.mock('$lib/stores/toast.store', () => ({
    toasts: { success: vi.fn(), error: toastError, info: vi.fn() },
}));
vi.mock('$lib/components/sections', async () => ({
    SectionRenderer: (await import('$lib/__fixtures__/SectionProbe.svelte')).default,
}));
vi.mock('./item-handlers', () => ({
    handleItemClick: vi.fn(),
    handleItemPlay: vi.fn(),
    handleItemRequest: vi.fn(),
    handleItemMore: vi.fn(),
    handleNavigateToWatch: vi.fn(),
}));

import WatchingStrip from './WatchingStrip.svelte';

const episode = (series: string, number: number) => ({
    id: `${series}-${number}`,
    externalIds: { internal: `${series}-${number}` },
    mediaType: 'episode',
    seriesId: series,
    title: `${series} E${number}`,
    seasonNumber: 1,
    episodeNumber: number,
});
const row = (...items: ReturnType<typeof episode>[]) => ({
    data: {
        sections: [
            { id: 'continue-watching', type: 'continue-watching', title: 'Continue', items },
        ],
    },
    error: null,
});
const titles = () => screen.queryAllByTestId('card').map((el) => el.textContent);

beforeEach(() => {
    vi.clearAllMocks();
    pageStore.set({ data: { watchingSections: null }, url: new URL('http://localhost/') });
    getWatching.mockResolvedValue(row(episode('Alpha', 1), episode('Beta', 4)));
    markWatched.mockResolvedValue({ data: { watched: true }, error: null });
});
afterEach(cleanup);

async function mountAndMark(title: string): Promise<void> {
    render(WatchingStrip);
    await waitFor(() => expect(titles()).toEqual(['Alpha E1', 'Beta E4']));
    await fireEvent.click(screen.getByText(title));
}

test('shows the next episode at the same position although the server sorts it first', async () => {
    render(WatchingStrip);
    await waitFor(() => expect(titles()).toEqual(['Alpha E1', 'Beta E4']));
    getWatching.mockResolvedValue(row(episode('Beta', 5), episode('Alpha', 1)));
    await fireEvent.click(screen.getByText('Beta E4'));
    await waitFor(() => expect(titles()).toEqual(['Alpha E1', 'Beta E5']));
    expect(markWatched).toHaveBeenCalledWith('Beta-4', expect.anything());
});

test('drops the card after the last episode', async () => {
    render(WatchingStrip);
    await waitFor(() => expect(titles()).toEqual(['Alpha E1', 'Beta E4']));
    getWatching.mockResolvedValue(row(episode('Alpha', 1)));
    await fireEvent.click(screen.getByText('Beta E4'));
    await waitFor(() => expect(titles()).toEqual(['Alpha E1']));
});

test('a failed mark keeps the card and says so', async () => {
    markWatched.mockResolvedValue({ data: null, error: 'offline' });
    await mountAndMark('Beta E4');
    await waitFor(() => expect(toastError).toHaveBeenCalledOnce());
    expect(titles()).toEqual(['Alpha E1', 'Beta E4']);
});

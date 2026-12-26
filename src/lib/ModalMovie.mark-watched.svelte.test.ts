// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Marking an episode from the series dialog refreshes the episode counts; the undo state stays. */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { bumpWatchStateVersion, watchStateVersion } from '$lib/stores/watch-state-version';
import ModalMovie from './ModalMovie.svelte';

const mocks = vi.hoisted(() => ({ context: vi.fn(), toggle: vi.fn() }));

vi.mock('$app/stores', () => ({
    page: writable({
        data: { features: { social: false, socialReviews: false }, user: {} },
        url: new URL('http://localhost/'),
    }),
}));
vi.mock('$lib/components/modal', async () => {
    const empty = (await import('./__fixtures__/EmptyModalSection.svelte')).default;
    return {
        ModalHeader: empty,
        ModalActions: (await import('./__fixtures__/ModalActionsProbe.svelte')).default,
        ModalBody: empty,
        ModalAudiobookDetails: empty,
        ModalAudiobookSeries: empty,
        ModalSeasons: empty,
        SetSeriesProgressModal: empty,
    };
});
vi.mock('$lib/components/media', async () => ({
    SeriesEpisodePicker: (await import('./__fixtures__/EmptyModalSection.svelte')).default,
}));
vi.mock('$lib/api/content', async (original) => ({
    ...(await original<typeof import('$lib/api/content')>()),
    getMediaContext: mocks.context,
}));
vi.mock('$lib/utils/modal-data', async (original) => ({
    ...(await original<typeof import('$lib/utils/modal-data')>()),
    needsEnrichment: () => false,
    toggleWatchedStatus: mocks.toggle,
    enrichMediaData: vi.fn(async () => null),
    fetchSimilarContent: vi.fn(async () => []),
    fetchSocialActivity: vi.fn(async () => []),
    fetchUserRating: vi.fn(async () => null),
    fetchWatchedStatus: vi.fn(async () => false),
    fetchNextEpisode: vi.fn(async () => null),
}));

const uuid = '11111111-1111-4111-8111-111111111111';

function context(watched: number) {
    return {
        data: {
            details: {
                type: 'series',
                title: 'Harbour Lights',
                episodeCount: 8,
                availableEpisodeCount: 2,
                watchedEpisodeCount: watched,
                unwatchedEpisodeCount: 2 - watched,
            },
            watched: { watched: false },
            rating: { rating: null },
            nextEpisode: { id: 'episode-2', seasonNumber: 1, episodeNumber: 2 },
        },
        error: null,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    watchStateVersion.set(0);
    vi.stubGlobal('matchMedia', (media: string) => ({
        media,
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }));
    vi.stubGlobal(
        'IntersectionObserver',
        class {
            observe(): void {}
            disconnect(): void {}
        },
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it('keeps the undo state when the counts refresh after marking an episode', async () => {
    mocks.context.mockResolvedValue(context(1));
    mocks.toggle.mockImplementation(async (_id: string, watched: boolean) => {
        bumpWatchStateVersion();
        return !watched;
    });
    render(ModalMovie, {
        modalId: 'series',
        title: 'Harbour Lights',
        body: '',
        image: '/poster.jpg',
        mediaType: 'SERIES',
        externalIds: { internal: uuid },
    });
    const button = await screen.findByTestId('watched');
    await waitFor(() => expect(button.textContent).toBe('mark E2'));

    // As on a real network: the counts arrive after the mark itself was answered.
    mocks.context.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(context(2)), 30)),
    );
    const before = mocks.context.mock.calls.length;
    await fireEvent.click(button);
    await waitFor(() => expect(mocks.context.mock.calls.length).toBeGreaterThan(before));
    await new Promise((r) => setTimeout(r, 80));

    expect(button.textContent).toBe('undo E2');
    await fireEvent.click(button);
    expect(mocks.toggle).toHaveBeenLastCalledWith('episode-2', true);
});

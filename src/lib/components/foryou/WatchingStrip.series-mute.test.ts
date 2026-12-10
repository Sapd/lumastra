// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

/** "Not interested" on a For You new-episodes card: PUT, toast with Undo, failure and repeat paths. */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readable } from 'svelte/store';
import type { NewEpisodeAlert } from '$lib/schemas/api-for-you-responses';

const {
    pageStore,
    setSeriesPreference,
    toastSuccess,
    toastError,
    toastInfo,
    getNewEpisodes,
    loadInbox,
} = vi.hoisted(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { writable: makeStore } = require('svelte/store') as typeof import('svelte/store');
    return {
        pageStore: makeStore({
            data: {} as Record<string, unknown>,
            url: new URL('http://localhost/'),
        }),
        setSeriesPreference: vi.fn(),
        toastSuccess: vi.fn(),
        toastError: vi.fn(),
        toastInfo: vi.fn(),
        getNewEpisodes: vi.fn(),
        loadInbox: vi.fn(),
    };
});

vi.mock('$lib/paraglide/runtime.js', () => ({
    getLocale: () => 'en',
    setLocale: vi.fn(),
    locales: ['en', 'de'],
    isLocale: (v: string) => v === 'en' || v === 'de',
    experimentalStaticLocale: null,
}));
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/stores', () => ({ page: pageStore, navigating: readable(null) }));
vi.mock('$app/navigation', () => ({
    goto: vi.fn(),
    beforeNavigate: vi.fn(),
    afterNavigate: vi.fn(),
}));
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$lib/api/for-you', () => ({
    getWatching: vi.fn().mockResolvedValue({ data: { sections: [] }, error: null }),
    getNewEpisodes,
}));
vi.mock('$lib/api/notifications', () => ({ setSeriesPreference }));
vi.mock('$lib/stores/notification-inbox.js', () => ({
    notificationInbox: { loadInitial: loadInbox },
}));
vi.mock('$lib/stores/toast.store', () => ({
    toasts: { success: toastSuccess, error: toastError, info: toastInfo },
}));
vi.mock('$lib/components/sections', async () => ({
    SectionRenderer: (await import('../ui/Card.svelte')).default,
}));
vi.mock('$lib/utils/invalidate-when-idle', () => ({ invalidateWhenIdle: vi.fn() }));
vi.mock('./item-handlers', () => ({
    handleItemClick: vi.fn(),
    handleItemPlay: vi.fn(),
    handleItemRequest: vi.fn(),
    handleItemMore: vi.fn(),
    handleNavigateToWatch: vi.fn(),
}));

import WatchingStrip from './WatchingStrip.svelte';

const SERIES_ID = '11111111-1111-4111-8111-111111111111';

function alert(followReason: 'watched' | 'followed'): NewEpisodeAlert {
    return {
        id: '22222222-2222-4222-8222-222222222222',
        catalogId: '22222222-2222-4222-8222-222222222222',
        type: 'episode',
        ids: {},
        title: 'The Lighthouse Keeper',
        images: {},
        availability: { isAvailable: true, hasFile: true, canRequest: false },
        context: {
            series: { id: SERIES_ID, catalogId: SERIES_ID, title: 'Harbour Lights' },
            seasonNumber: 3,
            episodeNumber: 4,
            airDate: new Date().toISOString(),
        },
        reason: { kind: 'new_release', label: 'S3E4' },
        newEpisodes: { count: 1, watchedEpisodeCount: 5, followReason },
    };
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
}

async function mount(followReason: 'watched' | 'followed' = 'watched'): Promise<void> {
    getNewEpisodes.mockResolvedValue({ data: { items: [alert(followReason)] }, error: null });
    pageStore.set({
        data: { watchingSections: [], ssrRenderedAt: 0 },
        url: new URL('http://localhost/'),
    });
    render(WatchingStrip);
    await screen.findByText('Harbour Lights');
}

async function chooseNotInterested(): Promise<void> {
    await fireEvent.click(screen.getByRole('button', { name: /Harbour Lights, options/ }));
    await fireEvent.click(
        await screen.findByRole('menuitem', { name: 'Not interested in this series' }),
    );
}

const ok = { data: { choice: 'muted' }, error: null };

function undoAction(): { label: string; onClick: () => void } {
    return toastSuccess.mock.calls[0]![1].action;
}

beforeEach(() => {
    vi.clearAllMocks();
});
afterEach(() => cleanup());

describe('WatchingStrip "Not interested" on a new-episodes card', () => {
    test('success removes the card and shows a polite 10 s toast with Undo', async () => {
        setSeriesPreference.mockResolvedValue(ok);
        await mount();
        await chooseNotInterested();
        await waitFor(() => expect(screen.queryByText('Harbour Lights')).toBeNull());
        expect(setSeriesPreference).toHaveBeenCalledExactlyOnceWith(SERIES_ID, 'muted');
        // The server marked the series' unread rows read: the inbox badge is refreshed.
        expect(loadInbox).toHaveBeenCalledOnce();
        const opts = toastSuccess.mock.calls[0]![1];
        expect(opts.ariaLive).toBe('polite');
        expect(opts.timeout).toBe(10_000);
        expect(opts.action.label).toBe('Undo');
    });

    test('failure shows an error and keeps the card', async () => {
        setSeriesPreference.mockResolvedValue({ data: null, error: { message: 'x' } });
        await mount();
        await chooseNotInterested();
        await waitFor(() => expect(toastError).toHaveBeenCalled());
        expect(toastError.mock.calls[0]![1]).toEqual({ ariaLive: 'polite' });
        expect(toastSuccess).not.toHaveBeenCalled();
        expect(screen.getByText('Harbour Lights')).toBeTruthy();
    });

    test('Undo writes "none" for a watched card and brings the card back', async () => {
        setSeriesPreference.mockResolvedValue(ok);
        await mount('watched');
        await chooseNotInterested();
        await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
        undoAction().onClick();
        await waitFor(() => expect(screen.getByText('Harbour Lights')).toBeTruthy());
        expect(setSeriesPreference).toHaveBeenLastCalledWith(SERIES_ID, 'none');
    });

    test('Undo writes "following" for a followed card', async () => {
        setSeriesPreference.mockResolvedValue(ok);
        await mount('followed');
        await chooseNotInterested();
        await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
        undoAction().onClick();
        await waitFor(() =>
            expect(setSeriesPreference).toHaveBeenLastCalledWith(SERIES_ID, 'following'),
        );
    });

    test('Undo failure shows an error and the card stays away', async () => {
        setSeriesPreference.mockResolvedValueOnce(ok).mockRejectedValueOnce(new Error('offline'));
        await mount();
        await chooseNotInterested();
        await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
        undoAction().onClick();
        await waitFor(() => expect(toastError).toHaveBeenCalled());
        expect(screen.queryByText('Harbour Lights')).toBeNull();
    });

    test('a second "Not interested" while the first is pending sends one PUT', async () => {
        const pending = deferred<typeof ok>();
        setSeriesPreference.mockReturnValue(pending.promise);
        await mount();
        await chooseNotInterested();
        await fireEvent.click(screen.getByRole('button', { name: /Harbour Lights, options/ }));
        const item = await screen.findByRole('menuitem', { name: 'Not interested in this series' });
        expect(item.hasAttribute('disabled')).toBe(true);
        await fireEvent.click(item);
        expect(setSeriesPreference).toHaveBeenCalledTimes(1);
        pending.resolve(ok);
        await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    });
});

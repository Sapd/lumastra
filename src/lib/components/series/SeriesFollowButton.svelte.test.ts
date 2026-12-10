// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SeriesPreference } from '$lib/api/notifications.js';

const { getSeriesPreference, setSeriesPreference, toastSuccess, toastError, toastInfo, loadInbox } =
    vi.hoisted(() => ({
        loadInbox: vi.fn(),
        getSeriesPreference: vi.fn(),
        setSeriesPreference: vi.fn(),
        toastSuccess: vi.fn(),
        toastError: vi.fn(),
        toastInfo: vi.fn(),
    }));

vi.mock('$lib/paraglide/runtime.js', () => ({
    getLocale: () => 'en',
    setLocale: vi.fn(),
    locales: ['en', 'de'],
    isLocale: (v: string) => v === 'en' || v === 'de',
    experimentalStaticLocale: null,
}));
vi.mock('$lib/api/notifications.js', () => ({ getSeriesPreference, setSeriesPreference }));
vi.mock('$lib/stores/notification-inbox.js', () => ({
    notificationInbox: { loadInitial: loadInbox },
}));
vi.mock('$lib/stores/toast.store', () => ({
    toasts: { success: toastSuccess, error: toastError, info: toastInfo },
}));

import SeriesFollowButton from './SeriesFollowButton.svelte';

const ID = 'a3f5e8c7-1234-5678-90ab-cdef12345678';

function pref(over: Partial<SeriesPreference> = {}): { data: SeriesPreference; error: null } {
    return {
        data: {
            choice: 'none',
            effective: 'neutral',
            reason: 'none',
            watchedEpisodeCount: 0,
            ...over,
        },
        error: null,
    };
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
}

async function openMenu(name: RegExp): Promise<void> {
    await fireEvent.click(await screen.findByRole('button', { name }));
}

describe('SeriesFollowButton', () => {
    beforeEach(() => {
        getSeriesPreference.mockReset();
        setSeriesPreference.mockReset();
        toastSuccess.mockReset();
        toastError.mockReset();
        toastInfo.mockReset();
    });
    afterEach(() => cleanup());

    test('shows "Follow new episodes" for a neutral series', async () => {
        getSeriesPreference.mockResolvedValue(pref());
        render(SeriesFollowButton, { seriesId: ID, title: 'Show' });
        expect(await screen.findByText('Follow new episodes')).toBeTruthy();
        expect(getSeriesPreference).toHaveBeenCalledWith(ID);
    });

    test('auto_following shows the reason line with the watched count', async () => {
        getSeriesPreference.mockResolvedValue(
            pref({ effective: 'auto_following', reason: 'watched', watchedEpisodeCount: 5 }),
        );
        render(SeriesFollowButton, { seriesId: ID, title: 'Show' });
        // The reason sits in the menu, so the button keeps the action bar's height.
        await openMenu(/Following, options/);
        expect(await screen.findByText("Following · you've watched 5 episodes")).toBeTruthy();
    });

    test('auto_following with a watchlist reason', async () => {
        getSeriesPreference.mockResolvedValue(
            pref({ effective: 'auto_following', reason: 'watchlist' }),
        );
        render(SeriesFollowButton, { seriesId: ID, title: 'Show' });
        await openMenu(/Following, options/);
        expect(await screen.findByText('Following · on your watchlist')).toBeTruthy();
    });

    test('the menu button announces haspopup=menu and the state in its name', async () => {
        getSeriesPreference.mockResolvedValue(
            pref({ choice: 'following', effective: 'following', reason: 'explicit' }),
        );
        render(SeriesFollowButton, { seriesId: ID, title: 'Show' });
        const btn = await screen.findByRole('button', { name: /Following, options/ });
        expect(btn.getAttribute('aria-haspopup')).toBe('menu');
    });

    test('auto_following offers no no-op "Clear"', async () => {
        getSeriesPreference.mockResolvedValue(
            pref({ effective: 'auto_following', reason: 'watched', watchedEpisodeCount: 3 }),
        );
        render(SeriesFollowButton, { seriesId: ID, title: 'Show' });
        await openMenu(/Following, options/);
        expect(screen.getByRole('menuitem', { name: 'Not interested' })).toBeTruthy();
        expect(screen.queryByRole('menuitem', { name: 'Clear' })).toBeNull();
    });

    test('Not interested sets muted and shows a toast whose Undo restores the previous choice', async () => {
        getSeriesPreference.mockResolvedValue(pref());
        setSeriesPreference.mockResolvedValue(
            pref({ choice: 'muted', effective: 'muted', reason: 'none' }),
        );
        render(SeriesFollowButton, { seriesId: ID, title: 'Show' });
        await openMenu(/Follow new episodes, options/);
        await fireEvent.click(screen.getByRole('menuitem', { name: 'Not interested' }));

        await waitFor(() => expect(setSeriesPreference).toHaveBeenCalledWith(ID, 'muted'));
        await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
        // The server marked the series' unread rows read: the inbox badge is refreshed.
        expect(loadInbox).toHaveBeenCalledOnce();
        const [message, options] = toastSuccess.mock.calls[0]!;
        expect(message).toBe("You won't hear about Show again");
        expect(options.timeout).toBeGreaterThanOrEqual(10_000);
        expect(options.ariaLive).toBe('polite');
        expect(options.action.label).toBe('Undo');
        expect(await screen.findByText('Not interested')).toBeTruthy();

        setSeriesPreference.mockResolvedValue(pref());
        options.action.onClick();
        await waitFor(() => expect(setSeriesPreference).toHaveBeenLastCalledWith(ID, 'none'));
        expect(await screen.findByText('Follow new episodes')).toBeTruthy();
    });

    test('clearing an explicit follow that is still inferred says so', async () => {
        getSeriesPreference.mockResolvedValue(
            pref({ choice: 'following', effective: 'following', reason: 'explicit' }),
        );
        setSeriesPreference.mockResolvedValue(
            pref({ effective: 'auto_following', reason: 'watched', watchedEpisodeCount: 4 }),
        );
        render(SeriesFollowButton, { seriesId: ID, title: 'Show' });
        await openMenu(/Following, options/);
        await fireEvent.click(screen.getByRole('menuitem', { name: 'Clear' }));
        await waitFor(() => expect(setSeriesPreference).toHaveBeenCalledWith(ID, 'none'));
        await waitFor(() => expect(toastInfo).toHaveBeenCalled());
        expect(toastInfo.mock.calls[0]![0]).toBe(
            "Still following because you've watched 4 episodes",
        );
        expect(toastInfo.mock.calls[0]![1].ariaLive).toBe('polite');
    });

    test('Undo after the series prop changed writes to the original series only', async () => {
        const OTHER = 'b4f5e8c7-1234-5678-90ab-cdef12345678';
        getSeriesPreference.mockResolvedValue(pref());
        setSeriesPreference.mockResolvedValue(pref({ choice: 'muted', effective: 'muted' }));
        const { rerender } = render(SeriesFollowButton, { seriesId: ID, title: 'Show' });
        await openMenu(/Follow new episodes, options/);
        await fireEvent.click(screen.getByRole('menuitem', { name: 'Not interested' }));
        await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
        const options = toastSuccess.mock.calls[0]![1];

        getSeriesPreference.mockResolvedValue(
            pref({ choice: 'following', effective: 'following', reason: 'explicit' }),
        );
        await rerender({ seriesId: OTHER, title: 'Other' });
        expect(await screen.findByText('Following')).toBeTruthy();

        setSeriesPreference.mockResolvedValue(pref());
        options.action.onClick();
        await waitFor(() => expect(setSeriesPreference).toHaveBeenLastCalledWith(ID, 'none'));
        expect(screen.getByText('Following')).toBeTruthy();
        expect(screen.queryByText('Follow new episodes')).toBeNull();
    });

    test('an API error rolls the label back and shows an error toast', async () => {
        getSeriesPreference.mockResolvedValue(pref());
        setSeriesPreference.mockResolvedValue({ data: null, error: 'boom', status: 500 });
        render(SeriesFollowButton, { seriesId: ID, title: 'Show' });
        await openMenu(/Follow new episodes, options/);
        await fireEvent.click(screen.getByRole('menuitem', { name: 'Not interested' }));
        await waitFor(() => expect(toastError).toHaveBeenCalled());
        expect(screen.getByText('Follow new episodes')).toBeTruthy();
        expect(toastError.mock.calls[0]![1]).toEqual({ ariaLive: 'polite' });
        expect(toastSuccess).not.toHaveBeenCalled();
    });

    test('the trigger is disabled while the request is in flight', async () => {
        getSeriesPreference.mockResolvedValue(pref());
        const d = deferred<ReturnType<typeof pref>>();
        setSeriesPreference.mockReturnValue(d.promise);
        render(SeriesFollowButton, { seriesId: ID, title: 'Show' });
        await openMenu(/Follow new episodes, options/);
        await fireEvent.click(screen.getByRole('menuitem', { name: 'Not interested' }));
        const trigger = await screen.findByRole('button', { name: /options/ });
        await waitFor(() => expect((trigger as HTMLButtonElement).disabled).toBe(true));
        d.resolve(pref({ choice: 'muted', effective: 'muted' }));
        await waitFor(() => expect((trigger as HTMLButtonElement).disabled).toBe(false));
    });
});

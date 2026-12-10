// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

/**
 * NotificationDrawer — series preference surfaces: the Following list, the
 * "Not interested" list with Undo, and "Stop for this series" on a row.
 */

import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { writable } from 'svelte/store';

const {
    getSeriesPreference,
    listSeriesPreferences,
    setSeriesPreference,
    toastSuccess,
    toastError,
    toastInfo,
    loadInitial,
} = vi.hoisted(() => ({
    getSeriesPreference: vi.fn(),
    listSeriesPreferences: vi.fn(),
    setSeriesPreference: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    toastInfo: vi.fn(),
    loadInitial: vi.fn(),
}));

vi.mock('$lib/paraglide/runtime.js', () => ({
    getLocale: () => 'en',
    setLocale: vi.fn(),
    locales: ['en', 'de'],
    isLocale: (v: string) => v === 'en' || v === 'de',
    experimentalStaticLocale: null,
}));
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/api/notifications.js', () => ({
    getSeriesPreference,
    listSeriesPreferences,
    setSeriesPreference,
}));
vi.mock('$lib/stores/toast.store', () => ({
    toasts: { success: toastSuccess, error: toastError, info: toastInfo },
}));
vi.mock('$lib/stores/notification-inbox.js', async () => {
    const SERIES = '11111111-1111-4111-8111-111111111111';
    const row = (id: string, series: string, payload: Record<string, unknown> | null) => ({
        id,
        kind: 'library.new_episode',
        display: { title: 'New: headline' },
        payload,
        readAt: null,
        createdAt: new Date().toISOString(),
        expiresAt: null,
        link: { target: 'episode', mediaId: series },
    });
    const store = writable({
        items: [
            row('n1', SERIES, { seriesTitle: 'Harbor Lights' }),
            row('n2', '44444444-4444-4444-8444-444444444444', { seriesTitle: 'Paper Lanterns' }),
            row('n3', '55555555-5555-4555-8555-555555555555', null),
        ],
        pinned: [],
        unreadCount: 1,
        loading: false,
        error: null,
        hasMore: false,
        nextCursor: null,
    });
    return {
        notificationInbox: {
            subscribe: store.subscribe,
            loadInitial,
            markRead: vi.fn(),
            markAllRead: vi.fn(),
            remove: vi.fn(),
            clearAll: vi.fn(),
            loadMore: vi.fn(),
        },
        hrefFromLink: () => undefined,
        externalUrlFromLink: () => undefined,
    };
});

import NotificationDrawer from './NotificationDrawer.svelte';

const SERIES = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const GONE = '33333333-3333-4333-8333-333333333333';

function list(items: Array<{ seriesId: string; title: string; available?: boolean }>) {
    return {
        data: {
            items: items.map((i) => ({ available: true, ...i })),
            page: { limit: 50, nextCursor: null },
        },
        error: null,
    };
}

function pref(effective: 'neutral' | 'auto_following', watchedEpisodeCount = 0) {
    return {
        data: { choice: 'none', effective, reason: 'none', watchedEpisodeCount },
        error: null,
    };
}

beforeEach(() => {
    getSeriesPreference.mockReset();
    getSeriesPreference.mockResolvedValue({
        data: {
            choice: 'following',
            effective: 'following',
            reason: 'explicit',
            watchedEpisodeCount: 0,
        },
        error: null,
    });
    listSeriesPreferences.mockReset();
    setSeriesPreference.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    toastInfo.mockReset();
    loadInitial.mockReset();
    listSeriesPreferences.mockImplementation(async (choice: string) =>
        choice === 'following'
            ? list([{ seriesId: SERIES, title: 'Harbor Lights' }])
            : list([
                  { seriesId: OTHER, title: 'Quiet Orchard' },
                  { seriesId: GONE, title: '', available: false },
              ]),
    );
});
afterEach(cleanup);

/** Renders the open drawer and expands both series lists, which start collapsed. */
async function renderDrawer(): Promise<void> {
    render(NotificationDrawer, { props: { open: true, onclose: vi.fn() } });
    await fireEvent.click(await screen.findByRole('button', { name: /^Episode notifications \(/ }));
    await fireEvent.click(await screen.findByRole('button', { name: /^Not interested \(/ }));
}

describe('NotificationDrawer series lists', () => {
    test('both lists start collapsed and expand on click', async () => {
        render(NotificationDrawer, { props: { open: true, onclose: vi.fn() } });
        const toggle = await screen.findByRole('button', { name: 'Not interested (2)' });
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
        await fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(screen.getAllByRole('button', { name: /^Undo/ })).toHaveLength(2);
        const following = screen.getByRole('button', { name: 'Episode notifications (1)' });
        expect(following.getAttribute('aria-expanded')).toBe('false');
        expect(screen.queryByText('Harbor Lights')).toBeNull();
    });

    test('lists Not interested series; empty title reads Unavailable series', async () => {
        await renderDrawer();

        expect(await screen.findByText('Quiet Orchard')).toBeTruthy();
        expect(screen.getByText('Unavailable series')).toBeTruthy();
        expect(screen.getByRole('region', { name: 'Not interested' })).toBeTruthy();
    });

    test('Undo in the list sets none and removes the row', async () => {
        setSeriesPreference.mockResolvedValue(pref('neutral'));
        await renderDrawer();
        await screen.findByText('Quiet Orchard');

        const undoButtons = screen.getAllByRole('button', { name: /^Undo/ });
        await fireEvent.click(undoButtons[0]);

        expect(setSeriesPreference).toHaveBeenCalledWith(OTHER, 'none');
        await waitFor(() => expect(screen.queryByText('Quiet Orchard')).toBeNull());
        expect(screen.getByText('Unavailable series')).toBeTruthy();
    });

    test('Unfollow uses none; auto_following shows the still-following message', async () => {
        setSeriesPreference.mockResolvedValue(pref('auto_following', 3));
        await renderDrawer();
        await screen.findByText('Harbor Lights');

        await fireEvent.click(
            screen.getByRole('button', { name: 'Stop episode notifications for Harbor Lights' }),
        );

        expect(setSeriesPreference).toHaveBeenCalledWith(SERIES, 'none');
        expect(toastInfo).toHaveBeenCalledTimes(1);
        const [message, options] = toastInfo.mock.calls[0];
        expect(message).toContain('3 episodes');
        expect(options.ariaLive).toBe('polite');
        expect(options.timeout).toBeGreaterThanOrEqual(10_000);
        expect(options.action.label).toBe('Not interested');

        setSeriesPreference.mockResolvedValue(pref('neutral'));
        // The guard on this series is released a tick after the toast appears.
        await waitFor(() => {
            options.action.onClick();
            expect(setSeriesPreference).toHaveBeenLastCalledWith(SERIES, 'muted');
        });
    });

    test('Stop for this series mutes, shows an Undo toast and refreshes the inbox', async () => {
        setSeriesPreference.mockResolvedValue({
            data: { choice: 'muted', effective: 'muted', reason: 'none', watchedEpisodeCount: 0 },
            error: null,
        });
        await renderDrawer();
        await screen.findByText('Quiet Orchard');

        await fireEvent.click(screen.getAllByRole('button', { name: 'Stop for this series' })[0]);

        await waitFor(() => expect(setSeriesPreference).toHaveBeenCalledWith(SERIES, 'muted'));
        await waitFor(() => expect(loadInitial).toHaveBeenCalled());
        const [, options] = toastSuccess.mock.calls[0];
        expect(options.ariaLive).toBe('polite');
        expect(options.timeout).toBeGreaterThanOrEqual(10_000);
        expect(options.action.label).toBe('Undo');

        setSeriesPreference.mockResolvedValue(pref('neutral'));
        options.action.onClick();
        // SERIES is in the Following list, so Undo restores an explicit follow.
        await waitFor(() =>
            expect(setSeriesPreference).toHaveBeenLastCalledWith(SERIES, 'following'),
        );
    });

    test('Stop for a deleted series (404) says it is unavailable', async () => {
        setSeriesPreference.mockResolvedValue({ data: null, error: 'Not found', status: 404 });
        await renderDrawer();
        await screen.findByText('Quiet Orchard');

        await fireEvent.click(screen.getAllByRole('button', { name: 'Stop for this series' })[0]);

        await waitFor(() => expect(toastError).toHaveBeenCalled());
        expect(toastError.mock.calls[0][0]).toBe('Unavailable series');
        expect(toastSuccess).not.toHaveBeenCalled();
    });

    test('a second click while the PUT is in flight is ignored', async () => {
        setSeriesPreference.mockReturnValue(new Promise(() => {}));
        await renderDrawer();
        await screen.findByText('Quiet Orchard');

        const stop = screen.getAllByRole('button', { name: 'Stop for this series' })[0];
        await fireEvent.click(stop);
        await fireEvent.click(stop);

        await waitFor(() => expect(setSeriesPreference).toHaveBeenCalledTimes(1));
        expect(stop.getAttribute('aria-disabled')).toBe('true');
        expect((stop as HTMLButtonElement).disabled).toBe(true);
    });

    test('a second Undo click on the same list row is ignored', async () => {
        setSeriesPreference.mockReturnValue(new Promise(() => {}));
        await renderDrawer();
        await screen.findByText('Quiet Orchard');

        const undo = screen.getAllByRole('button', { name: /^Undo/ })[0];
        await fireEvent.click(undo);
        await fireEvent.click(undo);

        expect(setSeriesPreference).toHaveBeenCalledTimes(1);
        expect((undo as HTMLButtonElement).disabled).toBe(true);
    });

    test('Stop toast names the series from the payload, never the headline', async () => {
        setSeriesPreference.mockResolvedValue(pref('neutral'));
        await renderDrawer();
        await screen.findByText('Quiet Orchard');

        await fireEvent.click(screen.getAllByRole('button', { name: 'Stop for this series' })[1]);
        await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
        expect(toastSuccess.mock.calls[0][0]).toContain('Paper Lanterns');
        expect(toastSuccess.mock.calls[0][0]).not.toContain('New: headline');
    });

    test('Stop toast has no title text when nothing names the series', async () => {
        setSeriesPreference.mockResolvedValue(pref('neutral'));
        getSeriesPreference.mockResolvedValue({
            data: { choice: 'none', effective: 'neutral', reason: 'none', watchedEpisodeCount: 0 },
            error: null,
        });
        await renderDrawer();
        await screen.findByText('Quiet Orchard');

        await fireEvent.click(screen.getAllByRole('button', { name: 'Stop for this series' })[2]);
        await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
        expect(toastSuccess.mock.calls[0][0]).toBe('Not interested');
        expect(toastSuccess.mock.calls[0][0]).not.toContain('New: headline');
        // The stored choice was none, so Undo restores none.
        setSeriesPreference.mockResolvedValue(pref('neutral'));
        toastSuccess.mock.calls[0][1].action.onClick();
        await waitFor(() =>
            expect(setSeriesPreference).toHaveBeenLastCalledWith(
                '55555555-5555-4555-8555-555555555555',
                'none',
            ),
        );
    });

    test('a failing toast Undo shows an error', async () => {
        setSeriesPreference.mockResolvedValueOnce(pref('neutral'));
        await renderDrawer();
        await screen.findByText('Quiet Orchard');
        await fireEvent.click(screen.getAllByRole('button', { name: 'Stop for this series' })[0]);
        await waitFor(() => expect(toastSuccess).toHaveBeenCalled());

        setSeriesPreference.mockResolvedValue({ data: null, error: 'boom', status: 500 });
        toastSuccess.mock.calls[0][1].action.onClick();

        await waitFor(() => expect(toastError).toHaveBeenCalled());
    });

    test('a failing list Undo keeps the row and shows an error', async () => {
        setSeriesPreference.mockResolvedValue({ data: null, error: 'boom', status: 500 });
        await renderDrawer();
        await screen.findByText('Quiet Orchard');

        await fireEvent.click(screen.getAllByRole('button', { name: /^Undo/ })[0]);

        await waitFor(() => expect(toastError).toHaveBeenCalled());
        expect(screen.getByText('Quiet Orchard')).toBeTruthy();
    });

    test('a failing Unfollow keeps the row and shows an error', async () => {
        setSeriesPreference.mockResolvedValue({ data: null, error: 'boom', status: 500 });
        await renderDrawer();
        await screen.findByText('Harbor Lights');

        await fireEvent.click(
            screen.getByRole('button', { name: 'Stop episode notifications for Harbor Lights' }),
        );

        await waitFor(() => expect(toastError).toHaveBeenCalled());
        expect(screen.getByText('Harbor Lights')).toBeTruthy();
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readable, writable } from 'svelte/store';
import type { ExternalIds } from '$lib/types/api-common';
import type { RequestNotification } from '$lib/types/notifications';

const { getListeningSharing, updateListeningSharing, confirmDialog } = vi.hoisted(() => ({
    getListeningSharing: vi.fn(),
    updateListeningSharing: vi.fn(),
    confirmDialog: vi.fn(),
}));

// --- mocks: stores/runtime the footer reads ---
vi.mock('$app/stores', () => ({
    page: readable({ data: { features: { requests: true } }, url: new URL('http://localhost/') }),
}));
const trackedRequests = writable({ notifications: [] as RequestNotification[], lastPoll: 0 });
vi.mock('$lib/stores/request-notifications', () => ({
    requestNotifications: {
        subscribe: (run: Parameters<typeof trackedRequests.subscribe>[0]) =>
            trackedRequests.subscribe(run),
    },
}));
vi.mock('$lib/paraglide/runtime.js', () => ({
    getLocale: () => 'en',
    setLocale: vi.fn(),
    locales: ['en', 'de'],
    isLocale: (v: string) => v === 'en' || v === 'de',
    experimentalStaticLocale: null,
}));
vi.mock('$env/dynamic/public', () => ({ env: { PUBLIC_AUDIOBOOKURL: 'https://audio.example' } }));
vi.mock('$lib/stores/modal.store', () => ({
    modals: { replace: vi.fn(), closeAll: vi.fn() },
}));
vi.mock('$lib/stores/playerNavigation', () => ({
    saveReturnPath: vi.fn(),
    setNavigatingToPlayer: vi.fn(),
    clearNavigatingToPlayer: vi.fn(),
}));
vi.mock('$lib/utils/modal-utils', () => ({ openRequestModal: vi.fn(), confirmDialog }));
vi.mock('$lib/api/content.js', () => ({ getListeningSharing, updateListeningSharing }));

// --- mocks: heavy child components (unrelated to the branch chain under test) ---
vi.mock('$lib/components/ui', async () => ({
    WatchlistButton: (await import('./__fixtures__/WatchlistButtonProps.svelte')).default,
    SendToTVButton: vi.fn(),
    // Pass-through: the audiobook sharing toggle is wrapped in a Tooltip.
    Tooltip: (await import('./__fixtures__/TooltipPassthrough.svelte')).default,
}));
vi.mock('$lib/components/series/SeriesFollowButton.svelte', async () => ({
    default: (await import('./__fixtures__/SeriesFollowStub.svelte')).default,
}));
vi.mock('$lib/components/playlist', () => ({ PlaylistButton: vi.fn() }));
vi.mock('$lib/components/AIRatingButton.svelte', () => ({ default: vi.fn() }));
vi.mock('$lib/components/SeasonSelectorModal.svelte', () => ({ default: vi.fn() }));
vi.mock('./DebugPanel.svelte', () => ({ default: vi.fn() }));

vi.mock('$lib/pwa', () => ({ isPWAInstalled: vi.fn(() => false) }));

import ModalActions from './ModalActions.svelte';

// Name kept from when these ids also carried a Jellyfin id (the API no longer
// sends one); the internal UUID is what every branch below keys on.
const withJellyfin: ExternalIds = {
    internal: 'a3f5e8c7-1234-5678-90ab-cdef12345678',
};

describe('ModalActions watched button: click marks, hover offers more', () => {
    const props = {
        mediaType: 'tv',
        isSeries: true,
        isAvailable: true,
        isWatched: false,
        nextEpisode: { seasonNumber: 1, episodeNumber: 2 },
        nextEpisodeId: 'next-ep-uuid',
        externalIds: withJellyfin,
    };
    const menu = () => screen.queryByRole('menu');
    const button = () => screen.getByRole('button', { name: /Mark S1E2 as watched/i });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    afterEach(() => cleanup());

    test('a slow mouse click still marks the episode and opens no menu', async () => {
        const onclick = vi.fn();
        render(ModalActions, { ...props, onclick, onsetprogress: vi.fn() });
        await fireEvent.pointerDown(button(), { pointerType: 'mouse', button: 0, pointerId: 1 });
        await wait(600);
        expect(menu()).toBeNull();
        await fireEvent.pointerUp(button(), { pointerType: 'mouse', button: 0, pointerId: 1 });
        await fireEvent.click(button());
        expect(onclick).toHaveBeenCalledTimes(1);
    });

    test('hover opens the menu; leaving closes it, unless the pointer moves onto it', async () => {
        const onsetprogress = vi.fn();
        render(ModalActions, { ...props, onsetprogress, onmarkallwatched: vi.fn() });
        await fireEvent.pointerEnter(button(), { pointerType: 'mouse' });
        await waitFor(() => expect(menu()).not.toBeNull());
        expect(screen.getAllByRole('menuitem').map((el) => el.textContent?.trim())).toEqual([
            'Mark S1E2 as watched',
            'Mark all episodes watched',
            'Manage watch progress…',
        ]);

        await fireEvent.pointerLeave(button(), { pointerType: 'mouse' });
        await fireEvent.pointerEnter(menu()!, { pointerType: 'mouse' });
        await wait(300);
        expect(menu()).not.toBeNull();
        await fireEvent.click(screen.getByRole('menuitem', { name: /Manage watch progress/ }));
        expect(onsetprogress).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(menu()).toBeNull());

        await fireEvent.pointerEnter(button(), { pointerType: 'mouse' });
        await waitFor(() => expect(menu()).not.toBeNull());
        await fireEvent.pointerLeave(button(), { pointerType: 'mouse' });
        await waitFor(() => expect(menu()).toBeNull());
    });

    test('a movie has nothing more to offer: hover opens no menu', async () => {
        render(ModalActions, {
            mediaType: 'movie',
            isAvailable: true,
            isWatched: false,
            externalIds: withJellyfin,
            onsetprogress: vi.fn(),
            onmarkallwatched: vi.fn(),
        });
        await fireEvent.pointerEnter(screen.getByRole('button', { name: /Mark Movie as/i }), {
            pointerType: 'mouse',
        });
        await wait(250);
        expect(menu()).toBeNull();
    });
});

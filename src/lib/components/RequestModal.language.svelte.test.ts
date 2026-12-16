// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const api = vi.hoisted(() => ({
    getRequestQuota: vi.fn(),
    submitRequest: vi.fn(),
    getLanguageWish: vi.fn(),
    putLanguageWish: vi.fn(),
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('$lib/api/content', () => api);
vi.mock('$lib/stores/toast.store', () => ({ toasts }));
vi.mock('$lib/stores/modal.store', () => ({ modals: { close: vi.fn(async () => {}) } }));
vi.mock('$lib/stores/request-notifications', () => ({
    requestNotifications: { addRequest: vi.fn() },
}));
vi.mock('$lib/stores/appConfig', () => ({
    featureYoutubeModals: {
        subscribe: (run: (v: boolean) => void) => {
            run(false);
            return () => {};
        },
    },
}));

import RequestModal from './RequestModal.svelte';

const props = {
    modalId: 'm',
    externalIds: { tmdb: '603' },
    mediaType: 'movie' as const,
    title: 'Example Film',
};
const options = { audio: ['de', 'original'], subtitles: ['en', 'fr'] };

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    toasts.success.mockReset();
    toasts.error.mockReset();
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: false })),
    );
    api.getRequestQuota.mockResolvedValue({ data: { quota: null }, error: null });
    api.submitRequest.mockResolvedValue({
        data: { id: 77, requestedAt: '2026-12-16T10:00:00.000Z' },
        error: null,
    });
    api.getLanguageWish.mockResolvedValue({
        data: { options, wish: null, locked: false },
        error: null,
        status: 200,
    });
    api.putLanguageWish.mockResolvedValue({
        data: { options, wish: null, locked: false },
        error: null,
    });
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const requestButton = () => screen.getByRole('button', { name: 'Request' });

describe('RequestModal language wish', () => {
    test('shows the picker starting on the server default, pinning nothing', async () => {
        render(RequestModal, { props });
        const select = (await screen.findByRole('combobox')) as HTMLSelectElement;
        expect(select.value).toBe('');
        expect(api.getLanguageWish).toHaveBeenCalledWith({ mediaType: 'movie', tmdb: 603 });
    });

    test('requesting without touching the picker stores no wish (the server default applies)', async () => {
        render(RequestModal, { props });
        await screen.findByRole('combobox');
        await fireEvent.click(requestButton());
        await waitFor(() => expect(api.submitRequest).toHaveBeenCalled());
        expect(api.putLanguageWish).not.toHaveBeenCalled();
    });

    test('a picked language and subtitles are stored with the new request id', async () => {
        render(RequestModal, { props });
        const select = await screen.findByRole('combobox');
        await fireEvent.change(select, { target: { value: 'original' } });
        await fireEvent.click(screen.getByRole('checkbox', { name: /English/ }));
        await fireEvent.click(requestButton());
        await waitFor(() =>
            expect(api.putLanguageWish).toHaveBeenCalledWith({
                mediaType: 'movie',
                tmdbId: 603,
                requestId: 77,
                audio: ['original'],
                subtitles: ['en'],
            }),
        );
        // The request body itself is unchanged: Seerr gets no language field.
        expect(api.submitRequest).toHaveBeenCalledWith({
            externalIds: { tmdb: '603' },
            mediaType: 'movie',
        });
    });

    test('a series is stored as tv', async () => {
        render(RequestModal, { props: { ...props, mediaType: 'series' } });
        await fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'original' } });
        await fireEvent.click(requestButton());
        await waitFor(() => expect(api.putLanguageWish).toHaveBeenCalled());
        expect(api.getLanguageWish).toHaveBeenCalledWith({ mediaType: 'tv', tmdb: 603 });
        expect(api.putLanguageWish.mock.calls[0][0]).toMatchObject({ mediaType: 'tv' });
    });

    test("starts from the user's own earlier wish and leaves it alone when untouched", async () => {
        api.getLanguageWish.mockResolvedValue({
            data: {
                options,
                wish: {
                    audio: ['original'],
                    subtitles: ['fr'],
                    requestId: 3,
                    updatedAt: 'x',
                    own: true,
                    adminSet: false,
                },
                locked: false,
            },
            error: null,
            status: 200,
        });
        render(RequestModal, { props });
        const select = (await screen.findByRole('combobox')) as HTMLSelectElement;
        expect(select.value).toBe('original');
        expect((screen.getByRole('checkbox', { name: /French/ }) as HTMLInputElement).checked).toBe(
            true,
        );
        // Untouched: the stored wish stays as it is, nothing is sent.
        await fireEvent.click(requestButton());
        await waitFor(() => expect(api.submitRequest).toHaveBeenCalled());
        expect(api.putLanguageWish).not.toHaveBeenCalled();
    });

    test('with the feature off (404) there is no picker and nothing is stored', async () => {
        api.getLanguageWish.mockResolvedValue({ data: null, error: 'Not found', status: 404 });
        render(RequestModal, { props });
        await screen.findByRole('button', { name: 'Request' });
        expect(screen.queryByRole('combobox')).toBeNull();
        await fireEvent.click(requestButton());
        await waitFor(() => expect(api.submitRequest).toHaveBeenCalled());
        expect(api.putLanguageWish).not.toHaveBeenCalled();
    });

    test('no TMDB id means no picker', async () => {
        render(RequestModal, { props: { ...props, externalIds: { tvdb: '81189' } } });
        await screen.findByRole('button', { name: 'Request' });
        expect(api.getLanguageWish).not.toHaveBeenCalled();
        expect(screen.queryByRole('combobox')).toBeNull();
    });

    test('a wish that cannot be saved is reported but the request stands', async () => {
        api.putLanguageWish.mockResolvedValue({ data: null, error: 'Forbidden' });
        render(RequestModal, { props });
        await fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'original' } });
        await fireEvent.click(requestButton());
        await waitFor(() => expect(toasts.error).toHaveBeenCalled());
        expect(toasts.success).toHaveBeenCalled();
    });

    test('a locked title shows a read-only picker and sends nothing', async () => {
        api.getLanguageWish.mockResolvedValue({
            data: { options, wish: null, locked: true },
            error: null,
            status: 200,
        });
        render(RequestModal, { props });
        const select = (await screen.findByRole('combobox')) as HTMLSelectElement;
        expect(select.disabled).toBe(true);
        expect(screen.getByTestId('language-wish-locked')).toBeTruthy();
        await fireEvent.click(requestButton());
        await waitFor(() => expect(api.submitRequest).toHaveBeenCalled());
        expect(api.putLanguageWish).not.toHaveBeenCalled();
    });

    test('a user with no choices gets no picker', async () => {
        api.getLanguageWish.mockResolvedValue({
            data: { options: { audio: [], subtitles: [] }, wish: null, locked: false },
            error: null,
            status: 200,
        });
        render(RequestModal, { props });
        await screen.findByRole('button', { name: 'Request' });
        expect(screen.queryByRole('combobox')).toBeNull();
    });

    test('a request that returns no id says the languages were not stored', async () => {
        api.submitRequest.mockResolvedValue({
            data: { requestedAt: '2026-12-16T10:00:00.000Z' },
            error: null,
        });
        render(RequestModal, { props });
        await fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'original' } });
        await fireEvent.click(requestButton());
        await waitFor(() =>
            expect(toasts.error).toHaveBeenCalledWith('The languages you chose were not stored.'),
        );
        expect(api.putLanguageWish).not.toHaveBeenCalled();
    });

    test('a refused request (409) says the languages were not stored', async () => {
        api.submitRequest.mockResolvedValue({
            data: null,
            error: 'conflict',
            code: 'conflict',
            status: 409,
        });
        render(RequestModal, { props });
        await fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'original' } });
        await fireEvent.click(requestButton());
        await waitFor(() =>
            expect(toasts.error).toHaveBeenCalledWith('The languages you chose were not stored.'),
        );
        expect(api.putLanguageWish).not.toHaveBeenCalled();
    });

    test('an untouched picker on a refused request adds no extra message', async () => {
        api.submitRequest.mockResolvedValue({
            data: null,
            error: 'conflict',
            code: 'conflict',
            status: 409,
        });
        render(RequestModal, { props });
        await screen.findByRole('combobox');
        await fireEvent.click(requestButton());
        await waitFor(() => expect(api.submitRequest).toHaveBeenCalled());
        expect(toasts.error).not.toHaveBeenCalled();
    });

    const stored = {
        audio: ['original'],
        subtitles: ['fr'],
        requestId: 3,
        updatedAt: 'x',
        own: true,
        adminSet: false,
    };

    test('clearing a stored wish is read back from the server', async () => {
        api.getLanguageWish.mockResolvedValue({
            data: { options, wish: stored, locked: false },
            error: null,
            status: 200,
        });
        render(RequestModal, { props });
        await fireEvent.change(await screen.findByRole('combobox'), { target: { value: '' } });
        await fireEvent.click(screen.getByRole('checkbox', { name: /French/ }));
        // The server confirms the wish is gone.
        api.getLanguageWish.mockResolvedValue({
            data: { options, wish: null, locked: false },
            error: null,
            status: 200,
        });
        await fireEvent.click(requestButton());
        await waitFor(() => expect(api.getLanguageWish).toHaveBeenCalledTimes(2));
        expect(api.putLanguageWish).toHaveBeenCalledWith(
            expect.objectContaining({ audio: [], subtitles: [] }),
        );
        expect(toasts.error).not.toHaveBeenCalled();
    });

    test('a clear the server did not carry out is reported', async () => {
        api.getLanguageWish.mockResolvedValue({
            data: { options, wish: stored, locked: false },
            error: null,
            status: 200,
        });
        render(RequestModal, { props });
        await fireEvent.change(await screen.findByRole('combobox'), { target: { value: '' } });
        await fireEvent.click(screen.getByRole('checkbox', { name: /French/ }));
        await fireEvent.click(requestButton());
        await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    });

    test('back on the defaults with nothing stored sends nothing', async () => {
        render(RequestModal, { props });
        const select = await screen.findByRole('combobox');
        await fireEvent.change(select, { target: { value: 'original' } });
        await fireEvent.change(select, { target: { value: '' } });
        await fireEvent.click(requestButton());
        await waitFor(() => expect(api.submitRequest).toHaveBeenCalled());
        expect(api.putLanguageWish).not.toHaveBeenCalled();
    });
});

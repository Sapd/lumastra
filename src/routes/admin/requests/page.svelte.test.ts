// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$app/paths', () => ({ base: '', resolve: (path: string) => path }));

const api = vi.hoisted(() => ({
    getPendingArrRequests: vi.fn(),
    decideArrRequest: vi.fn(),
    getArrRequestOptions: vi.fn(),
}));
vi.mock('$lib/api/admin', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    ...api,
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('$lib/stores/toast.store', () => ({ toasts }));
vi.mock('$lib/components/admin', () => ({ AdminPageHeader: () => undefined }));

import Page from './+page.svelte';

const show = {
    id: 12,
    mediaType: 'tv',
    title: 'Example Show',
    year: 2024,
    posterUrl: '/api/image/tmdb:1396:tv/poster',
    seasons: [1, 2],
    requestedBy: 'alice',
    requestedAt: '2026-12-01T10:00:00.000Z',
    is4k: false,
    status: 'pending',
};
const film = {
    id: 13,
    mediaType: 'movie',
    title: 'Example Film',
    year: 2023,
    posterUrl: null,
    seasons: [],
    requestedBy: 'bob',
    requestedAt: '2026-12-02T10:00:00.000Z',
    is4k: false,
    status: 'pending',
};

const seerrOptions = {
    id: 12,
    mediaType: 'tv',
    is4k: false,
    current: { serverId: 1, profileId: 10, rootFolder: '/tv', seasons: [1, 2] },
    seasons: [
        { seasonNumber: 1, name: 'Season 1' },
        { seasonNumber: 2, name: 'Season 2' },
        { seasonNumber: 3, name: 'Season 3' },
    ],
    servers: [
        {
            id: 1,
            name: 'Main',
            isDefault: true,
            defaultProfileId: 10,
            defaultRootFolder: '/tv',
            profiles: [
                { id: 10, name: 'HD' },
                { id: 11, name: 'Ultra' },
            ],
            rootFolders: ['/tv', '/anime'],
        },
    ],
};

const failedFilm = { ...film, id: 14, title: 'Broken Film', status: 'failed' };

beforeEach(() => {
    vi.clearAllMocks();
    api.getPendingArrRequests.mockResolvedValue({
        data: { items: [show, film], truncatedPending: false, truncatedFailed: false, failedUnavailable: false, titlesIncomplete: false },
        error: null,
        status: 200,
    });
    api.decideArrRequest.mockResolvedValue({ data: {}, error: null, status: 200 });
    api.getArrRequestOptions.mockResolvedValue({ data: seerrOptions, error: null, status: 200 });
});
afterEach(cleanup);

describe('Admin requests page', () => {
    it('lists each pending request with title, seasons and requester', async () => {
        render(Page);
        expect(await screen.findByText(/Example Show \(2024\)/)).toBeTruthy();
        expect(screen.getByText(/Example Film \(2023\)/)).toBeTruthy();
        expect(screen.getByText(/1, 2/)).toBeTruthy();
        expect(screen.getAllByRole('button', { name: /Approve|Freigeben/ })).toHaveLength(2);
    });

    it('approving removes the row and shows a toast', async () => {
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(screen.getAllByRole('button', { name: /Approve|Freigeben/ })[0]);
        await waitFor(() => expect(screen.queryByText(/Example Show/)).toBeNull());
        expect(api.decideArrRequest).toHaveBeenCalledWith(12, 'approve');
        expect(toasts.success).toHaveBeenCalledOnce();
        expect(screen.getByText(/Example Film/)).toBeTruthy();
    });

    it('declining removes the row and shows a toast', async () => {
        render(Page);
        await screen.findByText(/Example Film/);
        await fireEvent.click(screen.getAllByRole('button', { name: /Decline|Ablehnen/ })[1]);
        await waitFor(() => expect(screen.queryByText(/Example Film/)).toBeNull());
        expect(api.decideArrRequest).toHaveBeenCalledWith(13, 'decline');
        expect(toasts.success).toHaveBeenCalledOnce();
    });

    it('keeps the row and shows an error when the change fails', async () => {
        api.decideArrRequest.mockResolvedValue({ data: null, error: 'boom', status: 502 });
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(screen.getAllByRole('button', { name: /Approve|Freigeben/ })[0]);
        await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
        expect(screen.getByText(/Example Show/)).toBeTruthy();
    });

    it.each([
        ['Seerr no longer has it', 404, 'seerr_request_missing'],
        ['it is no longer pending', 409, 'seerr_request_not_pending'],
    ])('drops the row when %s', async (_why, status, details) => {
        api.decideArrRequest.mockResolvedValue({ data: null, error: 'x', status, details });
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(screen.getAllByRole('button', { name: /Approve|Freigeben/ })[0]);
        await waitFor(() => expect(screen.queryByText(/Example Show/)).toBeNull());
        expect(toasts.error).toHaveBeenCalledOnce();
    });

    it.each([
        ['a 404 from the switched-off tools', 404, undefined],
        ['a 401', 401, undefined],
        ['a 403', 403, undefined],
        ['a refused Seerr key', 502, 'seerr_key_rejected'],
    ])('keeps the row after %s', async (_what, status, details) => {
        api.decideArrRequest.mockResolvedValue({ data: null, error: 'x', status, details });
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(screen.getAllByRole('button', { name: /Approve|Freigeben/ })[0]);
        await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
        expect(screen.getByText(/Example Show/)).toBeTruthy();
    });

    it('says so when nothing is waiting', async () => {
        api.getPendingArrRequests.mockResolvedValue({
            data: { items: [], truncatedPending: false, truncatedFailed: false, failedUnavailable: false, titlesIncomplete: false },
            error: null,
            status: 200,
        });
        render(Page);
        expect(await screen.findByText(/No requests are waiting|Keine Anfrage wartet/)).toBeTruthy();
    });

    it('shows a persistent error, not stale rows, when a refresh fails', async () => {
        render(Page);
        await screen.findByText(/Example Show/);
        api.getPendingArrRequests.mockResolvedValue({ data: null, error: 'down', status: 503 });
        await fireEvent.click(screen.getByRole('button', { name: /Refresh|Aktualisieren/ }));
        expect(await screen.findByRole('alert')).toBeTruthy();
        expect(screen.queryByText(/Example Show/)).toBeNull();
        expect(screen.getByRole('button', { name: /Try again|Erneut versuchen/ })).toBeTruthy();
    });

    it('shows the error state when the first load fails', async () => {
        api.getPendingArrRequests.mockResolvedValue({ data: null, error: 'down', status: 503 });
        render(Page);
        expect(await screen.findByRole('alert')).toBeTruthy();
        expect(screen.queryByText(/No requests are waiting|Keine Anfrage wartet/)).toBeNull();
    });

    it('does not let an older list answer bring a decided row back', async () => {
        let resolveRefresh: (v: unknown) => void = () => undefined;
        render(Page);
        await screen.findByText(/Example Show/);
        // A refresh starts, and its answer (still holding the show) arrives only after the decision.
        api.getPendingArrRequests.mockReturnValueOnce(
            new Promise((resolve) => {
                resolveRefresh = resolve;
            }),
        );
        await fireEvent.click(screen.getByRole('button', { name: /Refresh|Aktualisieren/ }));
        await fireEvent.click(screen.getAllByRole('button', { name: /Approve|Freigeben/ })[0]);
        await waitFor(() => expect(screen.queryByText(/Example Show/)).toBeNull());
        resolveRefresh({
            data: { items: [show, film], truncatedPending: false, truncatedFailed: false, failedUnavailable: false, titlesIncomplete: false },
            error: null,
            status: 200,
        });
        await waitFor(() => expect(screen.getByText(/Example Film/)).toBeTruthy());
        expect(screen.queryByText(/Example Show/)).toBeNull();
    });

    it('ignores a list answer superseded by a newer refresh', async () => {
        let resolveOld: (v: unknown) => void = () => undefined;
        api.getPendingArrRequests
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveOld = resolve;
                }),
            )
            .mockResolvedValueOnce({
                data: { items: [film], truncatedPending: false, truncatedFailed: false, failedUnavailable: false, titlesIncomplete: false },
                error: null,
                status: 200,
            });
        render(Page);
        await fireEvent.click(await screen.findByRole('button', { name: /Refresh|Aktualisieren/ }));
        await screen.findByText(/Example Film/);
        resolveOld({
            data: { items: [show], truncatedPending: false, truncatedFailed: false, failedUnavailable: false, titlesIncomplete: false },
            error: null,
            status: 200,
        });
        await Promise.resolve();
        expect(screen.queryByText(/Example Show/)).toBeNull();
    });

    it('notes a truncated list and unloaded titles', async () => {
        api.getPendingArrRequests.mockResolvedValue({
            data: { items: [{ ...film, title: null }], truncatedPending: true, truncatedFailed: false, failedUnavailable: false, titlesIncomplete: true },
            error: null,
            status: 200,
        });
        render(Page);
        expect(await screen.findByText(/newest 100 requests|neuesten 100 Anfragen/)).toBeTruthy();
        expect(screen.getByText(/titles couldn't be loaded|Titel konnten nicht/)).toBeTruthy();
    });

    it('renders a row without requester or date with placeholders', async () => {
        api.getPendingArrRequests.mockResolvedValue({
            data: {
                items: [{ ...film, requestedBy: '', requestedAt: '' }],
                truncatedPending: false,
                truncatedFailed: false,
                failedUnavailable: false,
                titlesIncomplete: false,
            },
            error: null,
            status: 200,
        });
        render(Page);
        expect(await screen.findByText(/Unknown user|Unbekannter Benutzer/)).toBeTruthy();
    });

    it('shows markup in a title as text, in the row and in the toast', async () => {
        const evil = { ...film, title: '<img src=x onerror=alert(1)>' };
        api.getPendingArrRequests.mockResolvedValue({
            data: { items: [evil], truncatedPending: false, truncatedFailed: false, failedUnavailable: false, titlesIncomplete: false },
            error: null,
            status: 200,
        });
        const { container } = render(Page);
        await screen.findByText(/onerror=alert/);
        expect(container.querySelector('img[onerror]')).toBeNull();
        await fireEvent.click(screen.getAllByRole('button', { name: /Approve|Freigeben/ })[0]);
        await waitFor(() => expect(toasts.success).toHaveBeenCalledOnce());
        expect(String(toasts.success.mock.calls[0][0])).toContain('<img src=x onerror=alert(1)>');
    });
});

describe('Admin requests page: failed requests and approve options', () => {
    const optionsButton = () => screen.getAllByRole('button', { name: /^(Options|Optionen)$/ })[0];
    const approveWithOptions = () =>
        screen.getByRole('button', {
            name: /Approve with these options|Mit diesen Optionen freigeben/,
        });

    it('shows Try again only on failed requests, in their own section', async () => {
        api.getPendingArrRequests.mockResolvedValue({
            data: { items: [show, failedFilm], truncatedPending: false, truncatedFailed: false, failedUnavailable: false, titlesIncomplete: false },
            error: null,
            status: 200,
        });
        render(Page);
        await screen.findByText(/Broken Film/);
        expect(screen.getAllByRole('button', { name: /Try again|Erneut versuchen/ })).toHaveLength(1);
        expect(screen.getAllByRole('button', { name: /^(Approve|Freigeben)$/ })).toHaveLength(1);
        expect(screen.getAllByRole('button', { name: /^(Decline|Ablehnen)$/ })).toHaveLength(1);
    });

    it('does not show Try again when nothing failed', async () => {
        render(Page);
        await screen.findByText(/Example Show/);
        expect(screen.queryByRole('button', { name: /Try again|Erneut versuchen/ })).toBeNull();
    });

    it('retries a failed request and drops its row', async () => {
        api.getPendingArrRequests.mockResolvedValue({
            data: { items: [failedFilm], truncatedPending: false, truncatedFailed: false, failedUnavailable: false, titlesIncomplete: false },
            error: null,
            status: 200,
        });
        render(Page);
        await fireEvent.click(await screen.findByRole('button', { name: /Try again|Erneut versuchen/ }));
        await waitFor(() => expect(screen.queryByText(/Broken Film/)).toBeNull());
        expect(api.decideArrRequest).toHaveBeenCalledWith(14, 'retry');
    });

    it('opens the options with the request values and approves untouched as a plain approve', async () => {
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(optionsButton());
        await waitFor(() => expect(screen.getByLabelText('Season 1')).toBeTruthy());
        expect((screen.getByLabelText('Season 1') as HTMLInputElement).checked).toBe(true);
        expect((screen.getByLabelText('Season 3') as HTMLInputElement).checked).toBe(false);
        await fireEvent.click(approveWithOptions());
        await waitFor(() => expect(api.decideArrRequest).toHaveBeenCalled());
        expect(api.decideArrRequest).toHaveBeenCalledWith(12, 'approve', {});
    });

    it('sends only the changed seasons and profile', async () => {
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(optionsButton());
        await waitFor(() => expect(screen.getByLabelText('Season 3')).toBeTruthy());
        await fireEvent.click(screen.getByLabelText('Season 3'));
        await userEvent
            .setup()
            .selectOptions(screen.getByLabelText(/Quality profile|Qualitätsprofil/), 'Ultra');
        await fireEvent.click(approveWithOptions());
        await waitFor(() => expect(api.decideArrRequest).toHaveBeenCalled());
        expect(api.decideArrRequest).toHaveBeenCalledWith(12, 'approve', {
            seasons: [1, 2, 3],
            serverId: 1,
            profileId: 11,
        });
    });

    it('keeps the row and says so when Seerr no longer offers a choice', async () => {
        api.decideArrRequest.mockResolvedValue({ data: null, error: 'x', status: 422 });
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(optionsButton());
        await waitFor(() => expect(screen.getByLabelText('Season 1')).toBeTruthy());
        await fireEvent.click(approveWithOptions());
        await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
        expect(screen.getByText(/Example Show/)).toBeTruthy();
    });

    it('closes the options panel when Seerr no longer offers a choice, so reopening reloads it', async () => {
        api.decideArrRequest.mockResolvedValue({ data: null, error: 'x', status: 422 });
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(optionsButton());
        await waitFor(() => expect(screen.getByLabelText('Season 1')).toBeTruthy());
        await fireEvent.click(approveWithOptions());
        await waitFor(() => expect(screen.queryByTestId('request-options')).toBeNull());
        await fireEvent.click(optionsButton());
        await waitFor(() => expect(api.getArrRequestOptions).toHaveBeenCalledTimes(2));
    });

    it('reloads the options and says so when they were saved but approving failed', async () => {
        api.decideArrRequest.mockResolvedValue({
            data: null,
            error: 'x',
            status: 502,
            details: 'seerr_options_saved',
        });
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(optionsButton());
        await waitFor(() => expect(screen.getByLabelText('Season 1')).toBeTruthy());
        await fireEvent.click(approveWithOptions());
        await waitFor(() => expect(toasts.error).toHaveBeenCalledOnce());
        await waitFor(() => expect(api.getArrRequestOptions).toHaveBeenCalledTimes(2));
        expect(screen.getByText(/Example Show \(2024\)/)).toBeTruthy();
    });

    it.each([
        [404, 'seerr_request_missing'],
        [409, 'seerr_request_not_pending'],
    ])('drops the row when loading the options answers %i', async (status, details) => {
        api.getArrRequestOptions.mockResolvedValue({ data: null, error: 'x', status, details });
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(optionsButton());
        await waitFor(() => expect(screen.queryByText(/Example Show/)).toBeNull());
        expect(toasts.error).toHaveBeenCalledOnce();
    });

    it('shows a notice, not a silent empty section, when the failed list could not be read', async () => {
        api.getPendingArrRequests.mockResolvedValue({
            data: {
                items: [show],
                truncatedPending: false,
                truncatedFailed: false,
                failedUnavailable: true,
                titlesIncomplete: false,
            },
            error: null,
            status: 200,
        });
        render(Page);
        await screen.findByText(/Example Show/);
        expect(screen.getByText(/couldn't be added aren't available|nicht hinzugefügt werden konnten, sind gerade nicht/)).toBeTruthy();
    });

    it('notes truncation per section and shows the pending heading only with pending rows', async () => {
        api.getPendingArrRequests.mockResolvedValue({
            data: {
                items: [failedFilm],
                truncatedPending: false,
                truncatedFailed: true,
                failedUnavailable: false,
                titlesIncomplete: false,
            },
            error: null,
            status: 200,
        });
        render(Page);
        await screen.findByText(/Broken Film/);
        expect(screen.getByText(/newest 20|neuesten 20/)).toBeTruthy();
        expect(screen.queryByText(/Waiting for a decision|Wartet auf Entscheidung/)).toBeNull();
    });

    it('shows the seasons unselected for a series that names none, and needs a pick before approving', async () => {
        api.getArrRequestOptions.mockResolvedValue({
            data: { ...seerrOptions, current: { ...seerrOptions.current, seasons: [] } },
            error: null,
            status: 200,
        });
        render(Page);
        await screen.findByText(/Example Show/);
        await fireEvent.click(optionsButton());
        await waitFor(() => expect(screen.getByLabelText('Season 1')).toBeTruthy());
        expect((screen.getByLabelText('Season 1') as HTMLInputElement).checked).toBe(false);
        expect((approveWithOptions() as HTMLButtonElement).disabled).toBe(true);
        await fireEvent.click(screen.getByLabelText('Season 2'));
        await userEvent
            .setup()
            .selectOptions(screen.getByLabelText(/Quality profile|Qualitätsprofil/), 'Ultra');
        await fireEvent.click(approveWithOptions());
        await waitFor(() => expect(api.decideArrRequest).toHaveBeenCalled());
        expect(api.decideArrRequest).toHaveBeenCalledWith(12, 'approve', {
            seasons: [2],
            serverId: 1,
            profileId: 11,
        });
    });
});

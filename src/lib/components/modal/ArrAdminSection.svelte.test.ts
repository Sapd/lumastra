// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

import { cleanup, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArrTitleResponse } from '$lib/schemas/admin-arr-title';

const { getPageDataStub, setPageDataStub, getArrTitle } = vi.hoisted(() => {
    type PageDataStub = { data: Record<string, unknown>; url: URL };
    let stub: PageDataStub = { data: {}, url: new URL('http://localhost/') };
    return {
        getPageDataStub: () => stub,
        setPageDataStub: (next: PageDataStub) => {
            stub = next;
        },
        getArrTitle: vi.fn(),
    };
});
vi.mock('$app/stores', () => ({
    page: {
        subscribe: (run: (value: ReturnType<typeof getPageDataStub>) => void) => {
            run(getPageDataStub());
            return () => {};
        },
    },
}));
vi.mock('$lib/api/admin', () => ({ getArrTitle }));
vi.mock('$lib/paraglide/messages', () => ({
    modal_arr_admin_heading: () => 'Admin tools',
    modal_arr_open_sonarr: () => 'Open in Sonarr',
    modal_arr_open_radarr: () => 'Open in Radarr',
    modal_arr_open_seerr: () => 'Open in Seerr',
    modal_arr_monitored: () => 'Monitored',
    modal_arr_quality_profile: () => 'Quality profile',
    modal_arr_file_present: () => 'File present',
    modal_arr_yes: () => 'Yes',
    modal_arr_no: () => 'No',
    modal_arr_progress: ({ percent }: { percent: number }) => `In progress · ${percent} %`,
    modal_arr_progress_unavailable: () => 'Progress unavailable',
    modal_arr_episodes: ({ count, total }: { count: number; total: number }) =>
        `${count} of ${total} episodes`,
    modal_arr_unreachable: ({ service }: { service: string }) => `${service} not reachable`,
}));

import ArrAdminSection from './ArrAdminSection.svelte';

const full: ArrTitleResponse = {
    links: {
        sonarr: null,
        radarr: 'https://radarr.example.com/movie/603',
        seerr: 'https://seerr.example.com/movie/603',
    },
    service: 'radarr',
    status: 'ok',
    state: {
        service: 'radarr',
        monitored: true,
        qualityProfile: 'HD-1080p',
        hasFile: false,
        episodeFileCount: null,
        episodeCount: null,
        progressPercent: 42,
        progressUnavailable: false,
    },
};

function viewer(opts: { arrAdminTools?: boolean; isAdmin?: boolean; isModerator?: boolean }) {
    setPageDataStub({
        url: new URL('http://localhost/'),
        data: {
            arrAdminTools: opts.arrAdminTools ?? false,
            user: { isAdmin: opts.isAdmin ?? false, isModerator: opts.isModerator ?? false },
        },
    });
}

beforeEach(() => {
    getArrTitle.mockReset();
    getArrTitle.mockResolvedValue({ data: full, error: null, status: 200 });
});
afterEach(cleanup);

describe('ArrAdminSection', () => {
    it('shows links and all four state facts to an admin with the flag on', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        const { findByText, getByText, getByRole, queryByText } = render(ArrAdminSection, {
            mediaType: 'movie',
            tmdbId: '603',
        });

        await findByText('Admin tools');
        const radarr = getByRole('link', { name: 'Open in Radarr' });
        expect(radarr.getAttribute('href')).toBe('https://radarr.example.com/movie/603');
        expect(radarr.getAttribute('target')).toBe('_blank');
        expect(radarr.getAttribute('rel')).toBe('noopener noreferrer');
        expect(getByRole('link', { name: 'Open in Seerr' }).getAttribute('href')).toBe(
            'https://seerr.example.com/movie/603',
        );
        expect(queryByText('Open in Sonarr')).toBeNull();

        expect(getByText('Monitored')).toBeTruthy();
        expect(getByText('HD-1080p')).toBeTruthy();
        expect(getByText('File present')).toBeTruthy();
        expect(getByText('In progress · 42 %')).toBeTruthy();
        expect(getArrTitle).toHaveBeenCalledWith(
            { mediaType: 'movie', tmdb: 603, tvdb: undefined },
            expect.any(AbortSignal),
        );
    });

    it('passes the tvdb id for a series', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        render(ArrAdminSection, { mediaType: 'tv', tmdbId: 1396, tvdbId: '81189' });
        await waitFor(() => expect(getArrTitle).toHaveBeenCalled());
        expect(getArrTitle.mock.calls[0][0]).toEqual({ mediaType: 'tv', tmdb: 1396, tvdb: 81189 });
    });

    it('hides the progress line when nothing is in progress', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        getArrTitle.mockResolvedValue({
            data: { ...full, state: { ...full.state!, progressPercent: null, hasFile: true } },
            error: null,
            status: 200,
        });
        const { findByText, queryByText } = render(ArrAdminSection, {
            mediaType: 'movie',
            tmdbId: 603,
        });
        await findByText('Monitored');
        expect(queryByText(/In progress/)).toBeNull();
    });

    it.each([
        ['a moderator', { arrAdminTools: false, isAdmin: false, isModerator: true }],
        ['a moderator even if the flag leaked', { arrAdminTools: true, isModerator: true }],
        ['a non-admin', { arrAdminTools: false, isAdmin: false }],
        ['an admin with the flag off', { arrAdminTools: false, isAdmin: true }],
    ])('renders nothing and requests nothing for %s', async (_label, opts) => {
        viewer(opts);
        const { container } = render(ArrAdminSection, { mediaType: 'movie', tmdbId: 603 });
        await Promise.resolve();
        expect(getArrTitle).not.toHaveBeenCalled();
        expect(container.querySelector('[data-testid="arr-admin-section"]')).toBeNull();
    });

    it('renders nothing when no service knows the title', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        getArrTitle.mockResolvedValue({
            data: {
                links: { sonarr: null, radarr: null, seerr: null },
                service: 'radarr',
                status: 'not_found',
                state: null,
            },
            error: null,
            status: 200,
        });
        const { container } = render(ArrAdminSection, { mediaType: 'movie', tmdbId: 603 });
        await waitFor(() => expect(getArrTitle).toHaveBeenCalled());
        await Promise.resolve();
        expect(container.querySelector('[data-testid="arr-admin-section"]')).toBeNull();
    });

    it('renders nothing when the request fails', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        getArrTitle.mockResolvedValue({ data: null, error: 'Not Found', status: 404 });
        const { container } = render(ArrAdminSection, { mediaType: 'movie', tmdbId: 603 });
        await waitFor(() => expect(getArrTitle).toHaveBeenCalled());
        await Promise.resolve();
        expect(container.querySelector('[data-testid="arr-admin-section"]')).toBeNull();
    });

    it('skips the request without a TMDB id', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        render(ArrAdminSection, { mediaType: 'movie', tmdbId: undefined });
        await Promise.resolve();
        expect(getArrTitle).not.toHaveBeenCalled();
    });

    it('shows "N of M episodes" for a series', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        getArrTitle.mockResolvedValue({
            data: {
                ...full,
                service: 'sonarr',
                state: {
                    ...full.state!,
                    service: 'sonarr',
                    hasFile: true,
                    episodeFileCount: 12,
                    episodeCount: 24,
                    progressPercent: null,
                },
            },
            error: null,
            status: 200,
        });
        const { findByText } = render(ArrAdminSection, { mediaType: 'tv', tmdbId: 1396 });
        await findByText('12 of 24 episodes');
    });

    it('says the service is not reachable instead of hiding the section', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        getArrTitle.mockResolvedValue({
            data: {
                links: { sonarr: null, radarr: null, seerr: 'https://seerr.example.com/movie/603' },
                service: 'radarr',
                status: 'unreachable',
                state: null,
            },
            error: null,
            status: 200,
        });
        const { findByText, getByRole, queryByText } = render(ArrAdminSection, {
            mediaType: 'movie',
            tmdbId: 603,
        });
        await findByText('Radarr not reachable');
        expect(getByRole('link', { name: 'Open in Seerr' })).toBeTruthy();
        expect(queryByText('Monitored')).toBeNull();
    });

    it('says progress is unavailable when the queue could not be read', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        getArrTitle.mockResolvedValue({
            data: {
                ...full,
                state: { ...full.state!, progressPercent: null, progressUnavailable: true },
            },
            error: null,
            status: 200,
        });
        const { findByText, queryByText } = render(ArrAdminSection, {
            mediaType: 'movie',
            tmdbId: 603,
        });
        await findByText('Progress unavailable');
        expect(queryByText(/In progress/)).toBeNull();
    });

    it.each(['603abc', ' 603', '0', '-5', '2147483648', '6.03', ''])(
        'does not request for the malformed id %j',
        async (id) => {
            viewer({ arrAdminTools: true, isAdmin: true });
            render(ArrAdminSection, { mediaType: 'movie', tmdbId: id });
            await Promise.resolve();
            expect(getArrTitle).not.toHaveBeenCalled();
        },
    );

    it('drops a malformed tvdb id but still asks for the title', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        render(ArrAdminSection, { mediaType: 'tv', tmdbId: 1396, tvdbId: '81189x' });
        await waitFor(() => expect(getArrTitle).toHaveBeenCalled());
        expect(getArrTitle.mock.calls[0][0]).toEqual({
            mediaType: 'tv',
            tmdb: 1396,
            tvdb: undefined,
        });
    });

    it('swallows a rejected request and shows nothing', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        getArrTitle.mockRejectedValue(new DOMException('aborted', 'AbortError'));
        const { container } = render(ArrAdminSection, { mediaType: 'movie', tmdbId: 603 });
        await waitFor(() => expect(getArrTitle).toHaveBeenCalled());
        await Promise.resolve();
        expect(container.querySelector('[data-testid="arr-admin-section"]')).toBeNull();
    });

    it.each([403, 404])('a %i answer disables the section and is not retried', async (status) => {
        viewer({ arrAdminTools: true, isAdmin: true });
        getArrTitle.mockResolvedValue({ data: null, error: 'no', status });
        const view = render(ArrAdminSection, { mediaType: 'movie', tmdbId: 603 });
        await waitFor(() => expect(getArrTitle).toHaveBeenCalledTimes(1));
        await view.rerender({ mediaType: 'movie', tmdbId: 604 });
        await Promise.resolve();
        expect(getArrTitle).toHaveBeenCalledTimes(1);
    });

    it('keeps the previous answer on screen while the next title loads', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        const view = render(ArrAdminSection, { mediaType: 'movie', tmdbId: 603 });
        await view.findByText('HD-1080p');

        let resolveNext: (value: unknown) => void = () => {};
        getArrTitle.mockReturnValue(new Promise((resolve) => (resolveNext = resolve)));
        await view.rerender({ mediaType: 'movie', tmdbId: 604 });

        expect(view.queryByText('HD-1080p')).toBeTruthy();
        expect(
            view.container.querySelector('[data-testid="arr-admin-section"]')?.getAttribute('aria-busy'),
        ).toBe('true');

        resolveNext({
            data: { ...full, state: { ...full.state!, qualityProfile: 'Ultra-HD' } },
            error: null,
            status: 200,
        });
        await view.findByText('Ultra-HD');
        expect(view.queryByText('HD-1080p')).toBeNull();
    });
});

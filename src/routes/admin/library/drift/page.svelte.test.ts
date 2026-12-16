// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$app/paths', () => ({ base: '', resolve: (path: string) => path }));

const api = vi.hoisted(() => ({ getArrDrift: vi.fn() }));
vi.mock('$lib/api/admin', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    ...api,
}));
vi.mock('$lib/components/admin', () => ({ AdminPageHeader: () => undefined }));

import Page from './+page.svelte';

const item = (over = {}) => ({
    arrId: 1,
    title: 'Example Film',
    year: 2001,
    tmdbId: 101,
    tvdbId: null,
    arrEpisodeFiles: null,
    libraryEpisodeFiles: null,
    link: 'https://radarr.example.com/movie/example-film',
    ...over,
});
const service = (name: 'radarr' | 'sonarr', over = {}) => ({
    service: name,
    status: 'ok',
    total: 0,
    skipped: 0,
    missingInLumastra: [],
    missingInArr: [],
    missingInLumastraCount: 0,
    missingInArrCount: 0,
    ...over,
});
const report = (radarr = {}, sonarr = {}) => ({
    generatedAt: '2026-12-16T10:00:00.000Z',
    radarr: service('radarr', radarr),
    sonarr: service('sonarr', sonarr),
});
const ok = (data: unknown) => ({ data, error: null, status: 200 });

beforeEach(() => {
    api.getArrDrift.mockReset();
    api.getArrDrift.mockResolvedValue(ok(report()));
});
afterEach(cleanup);

describe('/admin/library/drift page', () => {
    it('shows a loading state first', async () => {
        api.getArrDrift.mockReturnValue(new Promise(() => {}));
        render(Page);
        expect(screen.getByText(/Loading the report|Bericht wird geladen/)).toBeTruthy();
    });

    it('lists both sides of a title with its Open-in link', async () => {
        api.getArrDrift.mockResolvedValue(
            ok(
                report(
                    {
                        total: 3,
                        missingInLumastra: [item()],
                        missingInLumastraCount: 1,
                        missingInArr: [item({ arrId: 2, title: 'Other Film', link: null })],
                        missingInArrCount: 1,
                    },
                    {
                        total: 2,
                        missingInArr: [
                            item({
                                arrId: 3,
                                title: 'Example Show',
                                tmdbId: null,
                                tvdbId: 5,
                                arrEpisodeFiles: 3,
                                libraryEpisodeFiles: 20,
                                link: null,
                            }),
                        ],
                        missingInArrCount: 1,
                    },
                ),
            ),
        );
        render(Page);
        expect(await screen.findByText(/Example Film \(2001\)/)).toBeTruthy();
        expect(screen.getByText(/Other Film/)).toBeTruthy();
        expect(
            screen.getByText(/3 episodes with a file.*20 playable|3 Episoden mit Datei.*20 abspielbare/),
        ).toBeTruthy();
        const link = screen.getByRole('link', { name: /Radarr/ });
        expect(link.getAttribute('href')).toBe('https://radarr.example.com/movie/example-film');
    });

    it('says unreachable, with no lists, instead of an empty report', async () => {
        api.getArrDrift.mockResolvedValue(ok(report({ status: 'unreachable' })));
        render(Page);
        expect(
            await screen.findByText(/Couldn't reach Radarr|Radarr war nicht erreichbar/),
        ).toBeTruthy();
        expect(screen.queryByTestId('drift-radarr-a')).toBeNull();
        expect(screen.queryByTestId('drift-radarr-b')).toBeNull();
        expect(screen.getByTestId('drift-sonarr-a')).toBeTruthy();
    });

    it('says not configured, with no lists', async () => {
        api.getArrDrift.mockResolvedValue(ok(report({}, { status: 'not_configured' })));
        render(Page);
        expect(
            await screen.findByText(/Sonarr is not set up|Sonarr ist nicht eingerichtet/),
        ).toBeTruthy();
        expect(screen.queryByTestId('drift-sonarr-a')).toBeNull();
    });

    it('says a rejected key and a library error in their own words', async () => {
        api.getArrDrift.mockResolvedValue(
            ok(report({ status: 'rejected_key' }, { status: 'library_error' })),
        );
        render(Page);
        expect(
            await screen.findByText(
                /Radarr rejected the configured API key|Radarr hat den hinterlegten/,
            ),
        ).toBeTruthy();
        expect(
            screen.getByText(/library could not be read|Bibliothek von Lumastra konnte nicht/),
        ).toBeTruthy();
    });

    it('says nothing to show for an ok but empty report', async () => {
        render(Page);
        expect(await screen.findAllByText(/Nothing to show here|nichts anzuzeigen/)).toHaveLength(
            4,
        );
    });

    it('says how many are shown when a list is cut', async () => {
        api.getArrDrift.mockResolvedValue(
            ok(report({ missingInLumastra: [item()], missingInLumastraCount: 620 })),
        );
        render(Page);
        expect(await screen.findByText(/Showing 1 of 620|1 von 620 angezeigt/)).toBeTruthy();
    });

    it('shows the count of titles that could not be compared and the report time', async () => {
        api.getArrDrift.mockResolvedValue(ok(report({ skipped: 4 })));
        render(Page);
        expect(
            await screen.findByText(/4 titles could not be compared|4 Titel konnten nicht/),
        ).toBeTruthy();
        expect(screen.getByText(/Report from|Bericht von/)).toBeTruthy();
    });

    it('shows one error and the retry button when the first load fails', async () => {
        api.getArrDrift.mockResolvedValue({ data: null, error: 'down', status: 503 });
        render(Page);
        expect(await screen.findByRole('alert')).toBeTruthy();
        expect(screen.getAllByRole('alert')).toHaveLength(1);
        expect(screen.getByRole('button', { name: /Try again|Erneut versuchen/ })).toBeTruthy();
    });

    it('keeps the previous report when a refresh fails', async () => {
        api.getArrDrift.mockResolvedValueOnce(
            ok(report({ missingInLumastra: [item()], missingInLumastraCount: 1 })),
        );
        render(Page);
        await screen.findByText(/Example Film/);
        api.getArrDrift.mockResolvedValue({ data: null, error: 'down', status: 503 });
        await fireEvent.click(screen.getByRole('button', { name: /Refresh|Aktualisieren/ }));
        await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
        expect(screen.getByText(/Example Film/)).toBeTruthy();
        expect(api.getArrDrift).toHaveBeenLastCalledWith(
            expect.objectContaining({ refresh: true }),
        );
    });

    it.each([403, 404])(
        'shows a no-access message for a %i, not the database message',
        async (status) => {
            api.getArrDrift.mockResolvedValue({ data: null, error: 'x', status });
            render(Page);
            expect(await screen.findByText(/No access|Kein Zugriff/)).toBeTruthy();
            expect(screen.queryByText(/Couldn't build|nicht erstellt/)).toBeNull();
        },
    );

    it('aborts the request when the page is destroyed', async () => {
        let signal: AbortSignal | undefined;
        api.getArrDrift.mockImplementation((options: { signal?: AbortSignal }) => {
            signal = options.signal;
            return new Promise(() => {});
        });
        const { unmount } = render(Page);
        await waitFor(() => expect(signal).toBeDefined());
        unmount();
        expect(signal?.aborted).toBe(true);
    });
});

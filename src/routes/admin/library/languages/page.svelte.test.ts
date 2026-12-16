// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$app/paths', () => ({ base: '', resolve: (path: string) => path }));

const api = vi.hoisted(() => ({ getLanguageReport: vi.fn() }));
vi.mock('$lib/api/admin', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    ...api,
}));
vi.mock('$lib/components/admin', () => ({ AdminPageHeader: () => undefined }));

import Page from './+page.svelte';

const axis = (over = {}) => ({
    wanted: ['de'],
    fromWish: false,
    status: 'missing',
    missing: [{ language: 'de', units: null, episodes: [] }],
    totalUnits: 1,
    uncheckedUnits: 0,
    uncheckedReasons: [],
    originalUnknown: false,
    ...over,
});
const row = (over = {}) => ({
    titleId: '00000000-0000-0000-0000-0000000000b1',
    mediaType: 'movie',
    title: 'Example Film',
    year: 2001,
    tmdbId: 101,
    audio: axis(),
    subtitles: null,
    missingPreferred: true,
    serviceLink: null,
    ...over,
});
const report = (rows: unknown[] = [row()], over = {}) => ({
    generatedAt: '2026-12-16T10:00:00.000Z',
    total: rows.length,
    offset: 0,
    limit: 50,
    rows,
    titlesChecked: rows.length,
    titlesNotCheckedYet: 0,
    titlesOriginalUnknown: 0,
    ...over,
});
const ok = (data: unknown) => ({ data, error: null, status: 200 });

beforeEach(() => {
    api.getLanguageReport.mockReset();
    api.getLanguageReport.mockResolvedValue(ok(report()));
});
afterEach(cleanup);

describe('/admin/library/languages page', () => {
    it('shows a loading state first', () => {
        api.getLanguageReport.mockReturnValue(new Promise(() => {}));
        render(Page);
        expect(screen.getByText(/Loading the report|Bericht wird geladen/)).toBeTruthy();
    });

    it('lists a title with what is missing, the wanted source and its links', async () => {
        api.getLanguageReport.mockResolvedValue(
            ok(
                report([
                    row({
                        subtitles: axis({ wanted: ['fr'], missing: [{ language: 'fr', units: null, episodes: [] }], fromWish: true }),
                        serviceLink: { service: 'radarr', url: 'https://radarr.example.com/movie/101' },
                    }),
                ]),
            ),
        );
        render(Page);
        expect(await screen.findByText(/Example Film \(2001\)/)).toBeTruthy();
        expect(screen.getByTestId('lang-audio-missing').textContent).toMatch(/German|Deutsch/);
        expect(screen.getByTestId('lang-subtitles-missing')).toBeTruthy();
        expect(screen.getByText(/Source: this title's wish|Quelle: Wunsch für diesen Titel/)).toBeTruthy();
        expect(screen.getByText(/Preferred audio language missing|Bevorzugte Tonsprache/)).toBeTruthy();
        const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
        expect(hrefs).toContain('https://radarr.example.com/movie/101');
        expect(hrefs).toContain('/admin/library/media/00000000-0000-0000-0000-0000000000b1');
        expect(hrefs).toContain('/admin/library/media/00000000-0000-0000-0000-0000000000b1?tab=files');
    });

    it('omits the subtitle search link when no subtitle is missing, and the service link when unknown', async () => {
        render(Page);
        await screen.findByText(/Example Film/);
        const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
        expect(hrefs.some((h) => h?.includes('tab=files'))).toBe(false);
        expect(hrefs.some((h) => h?.includes('radarr'))).toBe(false);
    });

    it('shows episode counts for a series and an unprobed axis as not checked', async () => {
        api.getLanguageReport.mockResolvedValue(
            ok(
                report([
                    row({
                        mediaType: 'tv',
                        title: 'Example Show',
                        audio: axis({
                            missing: [{ language: 'de', units: 3, episodes: ['S01E02', 'S01E03'] }],
                            totalUnits: 12,
                            uncheckedUnits: 2,
                        }),
                        subtitles: axis({ status: 'unchecked', missing: [], uncheckedUnits: 12, totalUnits: 12 }),
                        missingPreferred: true,
                    }),
                ]),
            ),
        );
        render(Page);
        expect(await screen.findByText(/3 of 12 episodes: S01E02, S01E03, \+1 more|3 von 12 Episoden: S01E02, S01E03, \+1 weitere/)).toBeTruthy();
        expect(screen.getByText(/\b2 not checked yet|\b2 noch nicht geprüft/)).toBeTruthy();
        expect(screen.getByTestId('lang-subtitles-unchecked')).toBeTruthy();
        expect(screen.queryByTestId('lang-subtitles-missing')).toBeNull();
    });

    it('says how many are shown when the list is cut, and pages on', async () => {
        api.getLanguageReport.mockResolvedValue(ok(report([row()], { total: 120 })));
        render(Page);
        expect(await screen.findByText(/Showing 1 of 120|1 von 120 angezeigt/)).toBeTruthy();
        await fireEvent.click(screen.getByRole('button', { name: /Next|Weiter/ }));
        await waitFor(() =>
            expect(api.getLanguageReport).toHaveBeenLastCalledWith(
                expect.objectContaining({ offset: 50, limit: 50 }),
            ),
        );
    });

    it('asks again from the first page when a filter changes', async () => {
        render(Page);
        await screen.findByText(/Example Film/);
        const [kind, type] = screen.getAllByRole('combobox');
        await fireEvent.change(kind, { target: { value: 'audio' } });
        await waitFor(() =>
            expect(api.getLanguageReport).toHaveBeenLastCalledWith(
                expect.objectContaining({ kind: 'audio', type: 'all', offset: 0 }),
            ),
        );
        await fireEvent.change(type, { target: { value: 'tv' } });
        await waitFor(() =>
            expect(api.getLanguageReport).toHaveBeenLastCalledWith(
                expect.objectContaining({ kind: 'audio', type: 'tv', offset: 0 }),
            ),
        );
    });

    it('says nothing to show for an empty result and how many titles were not probed', async () => {
        api.getLanguageReport.mockResolvedValue(
            ok(report([], { titlesChecked: 10, titlesNotCheckedYet: 4 })),
        );
        render(Page);
        expect(await screen.findByText(/No titles with a gap|Keine Titel mit Lücke/)).toBeTruthy();
        expect(screen.getByText(/4 of 10 titles|Bei 4 von 10 Titeln/)).toBeTruthy();
    });

    it('says when the original language is unknown instead of silently wanting nothing', async () => {
        api.getLanguageReport.mockResolvedValue(
            ok(
                report(
                    [
                        row({
                            audio: axis({ status: 'missing', wanted: ['en'], originalUnknown: true }),
                        }),
                    ],
                    { titlesOriginalUnknown: 2 },
                ),
            ),
        );
        render(Page);
        expect(await screen.findByTestId('lang-original-unknown')).toBeTruthy();
        expect(screen.getByTestId('lang-original-unknown-row')).toBeTruthy();
    });

    it('names why units are not checked yet', async () => {
        api.getLanguageReport.mockResolvedValue(
            ok(
                report([
                    row({
                        audio: axis({
                            status: 'unchecked',
                            missing: [],
                            uncheckedUnits: 1,
                            uncheckedReasons: ['untagged', 'unprobed'],
                        }),
                    }),
                ]),
            ),
        );
        render(Page);
        const line = await screen.findByTestId('lang-audio-unchecked');
        expect(line.textContent).toMatch(/without a language tag|ohne Sprachangabe/);
        expect(line.textContent).toMatch(/not probed yet|noch nicht untersucht/);
    });

    it('offers the not-checked filter and passes it on', async () => {
        render(Page);
        await screen.findByText(/Example Film/);
        const [kind] = screen.getAllByRole('combobox');
        await fireEvent.change(kind, { target: { value: 'unchecked' } });
        await waitFor(() =>
            expect(api.getLanguageReport).toHaveBeenLastCalledWith(
                expect.objectContaining({ kind: 'unchecked', offset: 0 }),
            ),
        );
    });

    it('keeps the shown filter when loading another one fails', async () => {
        render(Page);
        await screen.findByText(/Example Film/);
        const [kind] = screen.getAllByRole('combobox') as HTMLSelectElement[];
        api.getLanguageReport.mockResolvedValue({ data: null, error: 'down', status: 503 });
        await fireEvent.change(kind, { target: { value: 'audio' } });
        await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
        await waitFor(() => expect(kind.value).toBe('both'));
        // The next page request still uses the filter of the shown report.
        api.getLanguageReport.mockResolvedValue(ok(report([row()], { total: 120 })));
        await fireEvent.click(screen.getByRole('button', { name: /Refresh|Aktualisieren/ }));
        await waitFor(() =>
            expect(api.getLanguageReport).toHaveBeenLastCalledWith(
                expect.objectContaining({ kind: 'both', refresh: true }),
            ),
        );
    });

    it('refresh asks the server for a recompute', async () => {
        render(Page);
        await screen.findByText(/Example Film/);
        await fireEvent.click(screen.getByRole('button', { name: /Refresh|Aktualisieren/ }));
        await waitFor(() =>
            expect(api.getLanguageReport).toHaveBeenLastCalledWith(
                expect.objectContaining({ refresh: true }),
            ),
        );
    });

    it('goes back to the first page when the list shrank under the current page', async () => {
        api.getLanguageReport.mockResolvedValueOnce(ok(report([row()], { total: 120 })));
        render(Page);
        await screen.findByText(/Example Film/);
        api.getLanguageReport.mockResolvedValueOnce(ok(report([], { total: 60, offset: 50 })));
        api.getLanguageReport.mockResolvedValueOnce(ok(report([row()], { total: 60 })));
        await fireEvent.click(screen.getByRole('button', { name: /Next|Weiter/ }));
        await waitFor(() =>
            expect(api.getLanguageReport).toHaveBeenLastCalledWith(
                expect.objectContaining({ offset: 0 }),
            ),
        );
        expect(await screen.findByText(/Example Film/)).toBeTruthy();
    });

    it('does not render a service link that is not http(s)', async () => {
        api.getLanguageReport.mockResolvedValue(
            ok(report([row({ serviceLink: { service: 'radarr', url: 'javascript:alert(1)' } })])),
        );
        render(Page);
        await screen.findByText(/Example Film/);
        const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
        expect(hrefs.some((h) => h?.startsWith('javascript:'))).toBe(false);
    });

    it('shows one error and a retry when the first load fails', async () => {
        api.getLanguageReport.mockResolvedValue({ data: null, error: 'down', status: 503 });
        render(Page);
        expect(await screen.findByRole('alert')).toBeTruthy();
        expect(screen.getByRole('button', { name: /Try again|Erneut versuchen/ })).toBeTruthy();
    });

    it('keeps the previous report when a refresh fails', async () => {
        render(Page);
        await screen.findByText(/Example Film/);
        api.getLanguageReport.mockResolvedValue({ data: null, error: 'down', status: 503 });
        await fireEvent.click(screen.getByRole('button', { name: /Refresh|Aktualisieren/ }));
        await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
        expect(screen.getByText(/Example Film/)).toBeTruthy();
    });

    it.each([403, 404])('shows a no-access message for a %i', async (status) => {
        api.getLanguageReport.mockResolvedValue({ data: null, error: 'x', status });
        render(Page);
        expect(await screen.findByText(/No access|Kein Zugriff/)).toBeTruthy();
    });

    it('aborts the request when the page is destroyed', async () => {
        let signal: AbortSignal | undefined;
        api.getLanguageReport.mockImplementation((options: { signal?: AbortSignal }) => {
            signal = options.signal;
            return new Promise(() => {});
        });
        const { unmount } = render(Page);
        await waitFor(() => expect(signal).toBeDefined());
        unmount();
        expect(signal?.aborted).toBe(true);
    });
});

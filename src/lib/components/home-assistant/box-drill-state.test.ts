// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/** The drill's loading and level changes, without the component. Example titles are invented. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchResultItem } from '$lib/api/content';

const getSeriesSeasons = vi.fn();
const getSeriesEpisodes = vi.fn();
vi.mock('$lib/api/content', () => ({
    getSeriesSeasons: (...a: unknown[]) => getSeriesSeasons(...a),
    getSeriesEpisodes: (...a: unknown[]) => getSeriesEpisodes(...a),
}));

import { BoxDrill, drillOptionId } from './box-drill.svelte.js';

const series = {
    id: 'ser-1',
    catalogId: 'ser-1',
    type: 'series',
    ids: {},
    title: 'Harbour',
    images: {},
} as SearchResultItem;

const seasonNode = (number: number, episodeCount = 3, watchedCount = 0) => ({
    id: `s${number}`,
    seasonNumber: number,
    title: `Season ${number}`,
    episodeCount,
    watchedCount,
    episodes: { href: `/api/series/ser-1/episodes?season=${number}` },
});
const episodeNode = (number: number, finished = false, hasFile = true) => ({
    id: `e${number}`,
    type: 'episode',
    ids: {},
    title: `Lights ${number}`,
    images: {},
    durationMs: 60000,
    context: { episodeNumber: number },
    progress: { finished, positionMs: null, durationMs: null, fraction: null, updatedAt: null },
    availability: { isAvailable: hasFile, hasFile, canRequest: false },
});
const ok = (items: unknown[]) => ({ data: { items }, error: null, status: 200 });

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
}
function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
}
const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
    getSeriesSeasons.mockReset();
    getSeriesEpisodes.mockReset();
});

describe('BoxDrill', () => {
    it('loads the seasons, specials last, and preselects the next-up season', async () => {
        getSeriesSeasons.mockResolvedValue(
            ok([seasonNode(0, 2), seasonNode(2, 3, 1), seasonNode(1, 3, 3)]),
        );
        const drill = new BoxDrill();
        drill.enterSeries(series, 'harbour');
        expect(drill.level).toBe('seasons');
        expect(drill.status).toBe('loading');
        await flush();
        expect(drill.status).toBe('ready');
        expect(drill.seasons.map((s) => s.number)).toEqual([1, 2, 0]);
        expect(drill.active).toBe(1);
        expect(drill.label).toContain('Harbour');
        expect(drill.announcement).toContain('3');
    });

    it('skips straight to the episodes of a single season, and back leaves the drill', async () => {
        getSeriesSeasons.mockResolvedValue(ok([seasonNode(1)]));
        getSeriesEpisodes.mockResolvedValue(
            ok([episodeNode(1, true), episodeNode(2), episodeNode(3)]),
        );
        const drill = new BoxDrill();
        drill.enterSeries(series, 'harbour');
        await flush();
        expect(drill.level).toBe('episodes');
        expect(drill.status).toBe('ready');
        expect(drill.active).toBe(1);
        expect(drill.back('harbour')).toBe(false);
        expect(drill.level).toBe('none');
    });

    it('opens a season, preselects the first unwatched episode, and back restores the picked season', async () => {
        getSeriesSeasons.mockResolvedValue(ok([seasonNode(1), seasonNode(2), seasonNode(3)]));
        getSeriesEpisodes.mockResolvedValue(
            ok([
                episodeNode(1, true),
                episodeNode(2, true),
                episodeNode(3, false, false),
                episodeNode(4),
            ]),
        );
        const drill = new BoxDrill();
        drill.enterSeries(series, 'harbour');
        await flush();
        drill.move(1);
        expect(drill.active).toBe(1);
        const season = drill.activeRow as never;
        drill.enterSeason(season, 'harbour');
        expect(drill.level).toBe('episodes');
        await flush();
        expect(drill.active).toBe(3);
        expect(drill.episodes[2].playable).toBe(false);
        expect(drill.episodes[0].watched).toBe(true);
        expect(getSeriesEpisodes).toHaveBeenCalledWith(
            'ser-1',
            2,
            expect.objectContaining({ href: '/api/series/ser-1/episodes?season=2' }),
        );
        expect(drill.back('harbour')).toBe(true);
        expect(drill.level).toBe('seasons');
        expect(drill.active).toBe(1);
        expect(drill.back('harbour')).toBe(false);
        expect(drill.level).toBe('none');
    });

    it('filters the level locally from the typed text and keeps the original text', async () => {
        getSeriesSeasons.mockResolvedValue(ok([seasonNode(1), seasonNode(2)]));
        getSeriesEpisodes.mockResolvedValue(ok([episodeNode(1), episodeNode(2), episodeNode(4)]));
        const drill = new BoxDrill();
        drill.enterSeries(series, 'harbour');
        await flush();
        drill.syncDraft('harbour 2');
        expect(drill.rows.map((r) => (r as { number: number }).number)).toEqual([2]);
        drill.enterSeason(drill.rows[0] as never, 'harbour 2');
        await flush();
        // The "2" was spent on the seasons level: all episodes show.
        expect(drill.rows).toHaveLength(3);
        drill.syncDraft('harbour 24');
        expect(drill.rows.map((r) => (r as { number: number }).number)).toEqual([4]);
        // Search stays on the text the drill began with.
        expect(drill.searchBase).toBe('harbour');
        expect(getSeriesSeasons).toHaveBeenCalledTimes(1);
    });

    it('ends the drill when the query itself is edited, and keeps it when the input is emptied', async () => {
        getSeriesSeasons.mockResolvedValue(ok([seasonNode(1), seasonNode(2)]));
        const drill = new BoxDrill();
        drill.enterSeries(series, 'harbour');
        await flush();
        drill.syncDraft('');
        expect(drill.level).toBe('seasons');
        drill.syncDraft('harbou');
        expect(drill.level).toBe('none');
    });

    it('caches the seasons per series for the lifetime of the panel', async () => {
        getSeriesSeasons.mockResolvedValue(ok([seasonNode(1), seasonNode(2)]));
        const drill = new BoxDrill();
        drill.enterSeries(series, 'harbour');
        await flush();
        drill.exit();
        drill.enterSeries(series, 'harbour');
        expect(drill.status).toBe('ready');
        expect(getSeriesSeasons).toHaveBeenCalledTimes(1);
        drill.dispose();
        drill.enterSeries(series, 'harbour');
        await flush();
        expect(getSeriesSeasons).toHaveBeenCalledTimes(2);
    });

    it('aborts the request of a level that was left, and drops its late answer', async () => {
        const late = deferred<unknown>();
        getSeriesSeasons.mockReturnValue(late.promise);
        const drill = new BoxDrill();
        drill.enterSeries(series, 'harbour');
        const signal = getSeriesSeasons.mock.calls[0][1].signal as AbortSignal;
        expect(signal.aborted).toBe(false);
        drill.back('harbour');
        expect(signal.aborted).toBe(true);
        late.resolve(ok([seasonNode(1), seasonNode(2)]));
        await flush();
        expect(drill.level).toBe('none');
        expect(drill.seasons).toEqual([]);
    });

    it('ignores the answer of another series that was drilled in meanwhile', async () => {
        const first = deferred<unknown>();
        getSeriesSeasons
            .mockReturnValueOnce(first.promise)
            .mockResolvedValueOnce(ok([seasonNode(5), seasonNode(6)]));
        const drill = new BoxDrill();
        drill.enterSeries(series, 'harbour');
        drill.enterSeries(
            { ...series, id: 'ser-2', catalogId: 'ser-2', title: 'Other' } as SearchResultItem,
            'harbour',
        );
        await flush();
        first.resolve(ok([seasonNode(1), seasonNode(2)]));
        await flush();
        expect(drill.seasons.map((s) => s.number)).toEqual([5, 6]);
    });

    it('shows an error with a retry, and "not available" for a 404', async () => {
        getSeriesSeasons.mockResolvedValueOnce({ data: null, error: 'boom', status: 500 });
        const drill = new BoxDrill();
        drill.enterSeries(series, 'harbour');
        await flush();
        expect(drill.status).toBe('error');
        getSeriesSeasons.mockResolvedValueOnce(ok([seasonNode(1), seasonNode(2)]));
        drill.retry('harbour');
        await flush();
        expect(drill.status).toBe('ready');
        drill.exit();
        drill.dispose();
        getSeriesSeasons.mockResolvedValueOnce({ data: null, error: 'nope', status: 404 });
        drill.enterSeries(series, 'harbour');
        await flush();
        expect(drill.status).toBe('unavailable');
    });

    it('moves over the visible rows and wraps', async () => {
        getSeriesSeasons.mockResolvedValue(ok([seasonNode(1), seasonNode(2), seasonNode(3)]));
        const drill = new BoxDrill();
        drill.enterSeries(series, 'harbour');
        await flush();
        drill.active = 0;
        drill.move(-1);
        expect(drill.active).toBe(2);
        drill.move(1);
        expect(drill.active).toBe(0);
    });

    it('prefixes option ids with the level', () => {
        expect(drillOptionId('seasons', 1)).not.toBe(drillOptionId('episodes', 1));
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cfg = vi.hoisted(() => ({
    SONARR_EXTERNAL_URL: 'https://sonarr.example.com',
    RADARR_EXTERNAL_URL: 'https://radarr.example.com/',
}));
const radarr = vi.hoisted(() => ({ isConfigured: vi.fn(), getOrThrow: vi.fn() }));
const sonarr = vi.hoisted(() => ({ isConfigured: vi.fn(), getOrThrow: vi.fn() }));
/** Every property the service reads from the Radarr/Sonarr clients. */
const touched = vi.hoisted(() => new Set<string>());
const recorded = vi.hoisted(
    () =>
        <T extends object>(target: T): T =>
            new Proxy(target, {
                get(t, prop, receiver) {
                    if (typeof prop === 'string') touched.add(prop);
                    return Reflect.get(t, prop, receiver);
                },
            }),
);
const playable = vi.hoisted(() => ({ get: vi.fn() }));
const db = vi.hoisted(() => ({ getDb: vi.fn() }));
const arrErrors = vi.hoisted(() => ({
    ArrApiError: class ArrApiError extends Error {
        constructor(
            message: string,
            readonly status: number | null,
        ) {
            super(message);
            this.name = 'ArrApiError';
        }
    },
}));

vi.mock('$lib/server/config.js', () => ({ config: cfg }));
vi.mock('$lib/server/sonarr.js', () => ({
    radarrClient: recorded(radarr),
    sonarrClient: recorded(sonarr),
    ArrApiError: arrErrors.ArrApiError,
}));
vi.mock('$lib/server/database/connection.js', () => db);
vi.mock('$lib/server/database/queries/availability.queries.js', () => ({
    getPlayableByProviderId: playable.get,
}));

const {
    ARR_DRIFT_CACHE_TTL_MS,
    ARR_DRIFT_DEADLINE_MS,
    ARR_DRIFT_REFRESH_MIN_INTERVAL_MS,
    _resetArrDriftCache,
    loadArrDriftReport,
    seriesIsBehind,
} = await import('./arr-admin-drift.service.js');

const movie = (id: number, tmdbId: number, hasFile: boolean, extra = {}) => ({
    id,
    title: `Movie ${tmdbId}`,
    titleSlug: `movie-${tmdbId}`,
    tmdbId,
    year: 2000 + id,
    hasFile,
    monitored: true,
    ...extra,
});
const series = (id: number, tvdbId: number, files: number | undefined, extra = {}) => ({
    id,
    title: `Series ${tvdbId}`,
    titleSlug: `series-${tvdbId}`,
    tvdbId,
    tmdbId: tvdbId + 1,
    year: 2010,
    monitored: true,
    statistics: files === undefined ? undefined : { episodeFileCount: files, episodeCount: 10 },
    ...extra,
});

/** Library answers keyed by provider: external id -> playable episode count. */
function library(byProvider: Partial<Record<'tmdb' | 'tvdb' | 'imdb', Record<string, number>>>) {
    playable.get.mockImplementation(
        async (_sql, provider: 'tmdb' | 'tvdb' | 'imdb', _type: string, ids: string[]) => {
            const src = byProvider[provider] ?? {};
            return new Map(ids.filter((i) => i in src).map((i) => [i, src[i]]));
        },
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    _resetArrDriftCache();
    cfg.SONARR_EXTERNAL_URL = 'https://sonarr.example.com';
    cfg.RADARR_EXTERNAL_URL = 'https://radarr.example.com/';
    radarr.isConfigured.mockReturnValue(true);
    sonarr.isConfigured.mockReturnValue(true);
    radarr.getOrThrow.mockResolvedValue([]);
    sonarr.getOrThrow.mockResolvedValue([]);
    db.getDb.mockReturnValue({});
    library({});
});

afterEach(() => {
    vi.useRealTimers();
});

describe('movies (Radarr)', () => {
    it('puts a file Lumastra cannot play on list A, a playable title without a file on list B, matching on neither', async () => {
        radarr.getOrThrow.mockResolvedValue([
            movie(1, 101, true), // has file, not in Lumastra -> A
            movie(2, 102, false), // no file, playable in Lumastra -> B
            movie(3, 103, true), // both agree: playable
            movie(4, 104, false), // both agree: nothing
        ]);
        library({ tmdb: { '102': 0, '103': 0 } });

        const report = await loadArrDriftReport();

        expect(report.radarr.status).toBe('ok');
        expect(report.radarr.total).toBe(4);
        expect(report.radarr.missingInLumastra.map((i) => i.tmdbId)).toEqual([101]);
        expect(report.radarr.missingInArr.map((i) => i.tmdbId)).toEqual([102]);
        expect(report.radarr.missingInLumastra[0]).toMatchObject({
            arrId: 1,
            title: 'Movie 101',
            year: 2001,
            link: 'https://radarr.example.com/movie/movie-101',
        });
    });

    it('matches by IMDb id when the TMDB id misses, in one batched query per provider', async () => {
        radarr.getOrThrow.mockResolvedValue([
            movie(1, 101, true, { imdbId: 'tt0000101' }), // tmdb misses, imdb hits
            movie(2, 102, true), // misses everywhere -> A
            movie(3, 103, true), // tmdb hit
        ]);
        library({ tmdb: { '103': 0 }, imdb: { tt0000101: 0 } });

        const report = await loadArrDriftReport();

        expect(report.radarr.missingInLumastra.map((i) => i.tmdbId)).toEqual([102]);
        const calls = playable.get.mock.calls.filter((c) => c[2] === 'movie');
        expect(calls.map((c) => c[1])).toEqual(['tmdb', 'imdb']);
        // The IMDb query only asks for what the TMDB query did not find.
        expect([...calls[1][3]].sort()).toEqual(['tt0000101']);
        expect(radarr.getOrThrow).toHaveBeenCalledTimes(1);
        expect(radarr.getOrThrow).toHaveBeenCalledWith('/api/v3/movie');
    });

    it('links by title slug, falls back to the TMDB id, and gives no link without an External URL', async () => {
        radarr.getOrThrow.mockResolvedValue([
            movie(1, 55, true, { titleSlug: undefined }),
            movie(2, 56, true, { titleSlug: '' }),
            movie(3, 57, true, { titleSlug: 'a b' }),
        ]);
        const report = await loadArrDriftReport();
        const links = Object.fromEntries(
            report.radarr.missingInLumastra.map((i) => [i.tmdbId, i.link]),
        );
        expect(links[55]).toBe('https://radarr.example.com/movie/55');
        expect(links[56]).toBe('https://radarr.example.com/movie/56');
        expect(links[57]).toBe('https://radarr.example.com/movie/a%20b');

        _resetArrDriftCache();
        cfg.RADARR_EXTERNAL_URL = '';
        const again = await loadArrDriftReport();
        expect(again.radarr.missingInLumastra.every((i) => i.link === null)).toBe(true);
    });
});

describe('series (Sonarr)', () => {
    it('uses episode-file counts with the slack rule', async () => {
        sonarr.getOrThrow.mockResolvedValue([
            series(1, 201, 5), // Sonarr has files, Lumastra none -> A
            series(2, 202, 0), // Sonarr none, Lumastra plays -> B
            series(3, 203, 3), // Sonarr 3, Lumastra 20 -> B (fewer)
            series(4, 204, 8), // Sonarr 8, Lumastra 8 -> neither
            series(5, 205, 9), // Sonarr more than Lumastra -> neither
            series(6, 206, 0), // neither has files -> neither
            series(7, 207, 19), // Sonarr 19, Lumastra 20: inside the slack of 1 -> neither
            series(8, 208, 18), // Sonarr 18, Lumastra 20: gap 2 -> B
        ]);
        library({ tvdb: { '202': 4, '203': 20, '204': 8, '205': 6, '207': 20, '208': 20 } });

        const report = await loadArrDriftReport();

        expect(report.sonarr.status).toBe('ok');
        expect(report.sonarr.missingInLumastra.map((i) => i.tvdbId)).toEqual([201]);
        expect(report.sonarr.missingInArr.map((i) => i.tvdbId)).toEqual([202, 203, 208]);
        expect(report.sonarr.missingInArr[1]).toMatchObject({
            arrEpisodeFiles: 3,
            libraryEpisodeFiles: 20,
            link: 'https://sonarr.example.com/series/series-203',
        });
    });

    it('seriesIsBehind: Sonarr none, or more than 1 episode fewer than Lumastra', () => {
        expect(seriesIsBehind(0, 0)).toBe(true);
        expect(seriesIsBehind(0, 5)).toBe(true);
        expect(seriesIsBehind(9, 10)).toBe(false); // gap 1
        expect(seriesIsBehind(8, 10)).toBe(true); // gap 2
        expect(seriesIsBehind(12, 10)).toBe(false);
    });

    it('counts Sonarr episodes from seasons[] without season 0; specials do not change the result', async () => {
        const seasons = (special: number) => [
            { seasonNumber: 0, statistics: { episodeFileCount: special } },
            { seasonNumber: 1, statistics: { episodeFileCount: 6 } },
            { seasonNumber: 2, statistics: { episodeFileCount: 4 } },
        ];
        const specialsOnly = [{ seasonNumber: 0, statistics: { episodeFileCount: 5 } }];
        sonarr.getOrThrow.mockResolvedValue([
            // Series-level 10 + 20 specials = 30, regular episodes 10: matches Lumastra's 10.
            series(1, 701, 30, { seasons: seasons(20) }),
            // Same regular episodes, other specials: same verdict.
            series(2, 702, 11, { seasons: seasons(1) }),
            // Only specials have files on Sonarr's side and Lumastra lacks it: nothing regular, not list A.
            series(3, 703, 5, { seasons: specialsOnly }),
            // Specials only on Sonarr's side while Lumastra plays regular episodes: list B.
            series(4, 704, 5, { seasons: specialsOnly }),
        ]);
        library({ tvdb: { '701': 10, '702': 10, '704': 3 } });
        const report = await loadArrDriftReport();
        expect(report.sonarr.missingInLumastra).toEqual([]);
        expect(report.sonarr.missingInArr.map((i) => i.tvdbId)).toEqual([704]);
        expect(report.sonarr.missingInArr[0].arrEpisodeFiles).toBe(0);
        expect(report.sonarr.skipped).toBe(0);
    });

    it('falls back to the series-level count when seasons[] has no statistics', async () => {
        sonarr.getOrThrow.mockResolvedValue([
            series(1, 801, 7, { seasons: [{ seasonNumber: 1 }, { seasonNumber: 2 }] }),
        ]);
        const report = await loadArrDriftReport();
        expect(report.sonarr.missingInLumastra.map((i) => [i.tvdbId, i.arrEpisodeFiles])).toEqual([
            [801, 7],
        ]);
    });

    it('matches a series known to Lumastra only by TMDB id: not on list A', async () => {
        sonarr.getOrThrow.mockResolvedValue([series(1, 301, 6), series(2, 302, 6)]);
        library({ tmdb: { '302': 6 } }); // tvdb 301 unknown, tmdb 302 = series 301's tmdbId
        // Series 301 has tmdbId 302; series 302 has tmdbId 303 (not in the library).
        const report = await loadArrDriftReport();
        expect(report.sonarr.missingInLumastra.map((i) => i.tvdbId)).toEqual([302]);
        expect(playable.get.mock.calls.filter((c) => c[2] === 'tv').map((c) => c[1])).toEqual([
            'tvdb',
            'tmdb',
        ]);
    });

    it('takes the larger count when one series matches through two providers, never the sum', async () => {
        sonarr.getOrThrow.mockResolvedValue([series(1, 400, 5, { tmdbId: 401 })]);
        // tvdb finds the series first, so tmdb is never asked; the count is that item's.
        library({ tvdb: { '400': 12 }, tmdb: { '401': 30 } });
        const report = await loadArrDriftReport();
        expect(report.sonarr.missingInArr[0].libraryEpisodeFiles).toBe(12);
    });

    it('treats a playable series with 0 Sonarr files as drift even when Lumastra counts no episode flags', async () => {
        sonarr.getOrThrow.mockResolvedValue([series(1, 301, 0)]);
        library({ tvdb: { '301': 0 } });
        const report = await loadArrDriftReport();
        expect(report.sonarr.missingInArr.map((i) => i.tvdbId)).toEqual([301]);
    });

    it('percent-encodes the title slug in the link', async () => {
        sonarr.getOrThrow.mockResolvedValue([
            series(1, 501, 2, { titleSlug: 'a b' }),
            series(2, 502, 2, { titleSlug: '../admin' }),
        ]);
        const report = await loadArrDriftReport();
        const byTvdb = Object.fromEntries(
            report.sonarr.missingInLumastra.map((i) => [i.tvdbId, i.link]),
        );
        expect(byTvdb[501]).toBe('https://sonarr.example.com/series/a%20b');
        expect(byTvdb[502]).toContain('%2F');
        expect(byTvdb[502]).not.toContain('/../');
    });
});

describe('malformed records', () => {
    it('skips and counts them without throwing', async () => {
        radarr.getOrThrow.mockResolvedValue([
            null,
            'text',
            42,
            { id: 1, title: 'No ids', hasFile: true },
            movie(2, 202, 'yes' as unknown as boolean),
            movie(3, 303, true, { title: 7 }),
            movie(4, 1.5, true),
            movie(5, 505, true), // the one good record
        ]);
        sonarr.getOrThrow.mockResolvedValue([
            undefined,
            series(1, 601, undefined), // no statistics
            series(2, 602, 3, { statistics: { episodeFileCount: null } }),
            series(3, 0, 3, { tmdbId: undefined }), // no usable id
            series(4, 604, 3),
        ]);
        const report = await loadArrDriftReport();
        expect(report.radarr.status).toBe('ok');
        expect(report.radarr.total).toBe(8);
        expect(report.radarr.skipped).toBe(7);
        expect(report.radarr.missingInLumastra.map((i) => i.tmdbId)).toEqual([505]);
        expect(report.sonarr.total).toBe(5);
        expect(report.sonarr.skipped).toBe(4);
        expect(report.sonarr.missingInLumastra.map((i) => i.tvdbId)).toEqual([604]);
    });
});

describe('titles a service does not know', () => {
    it('are not drift: a library title missing from Radarr/Sonarr is on no list', async () => {
        library({ tmdb: { '999': 0 }, tvdb: { '998': 5 } });
        const report = await loadArrDriftReport();
        expect(report.radarr).toMatchObject({
            status: 'ok',
            total: 0,
            missingInArr: [],
            missingInLumastra: [],
        });
        expect(report.sonarr).toMatchObject({
            status: 'ok',
            total: 0,
            missingInArr: [],
            missingInLumastra: [],
        });
        expect(playable.get).not.toHaveBeenCalled();
    });
});

describe('service status', () => {
    it('reports not_configured without calling the service', async () => {
        radarr.isConfigured.mockReturnValue(false);
        const report = await loadArrDriftReport();
        expect(report.radarr.status).toBe('not_configured');
        expect(radarr.getOrThrow).not.toHaveBeenCalled();
        expect(report.sonarr.status).toBe('ok');
    });

    it('reports an outage as unreachable, not as an empty ok report, and does not cache it', async () => {
        radarr.getOrThrow.mockRejectedValueOnce(new arrErrors.ArrApiError('down', 503));
        const first = await loadArrDriftReport();
        expect(first.radarr).toMatchObject({ status: 'unreachable', total: 0 });
        expect(first.sonarr.status).toBe('ok');

        radarr.getOrThrow.mockResolvedValue([movie(1, 1, true)]);
        const second = await loadArrDriftReport();
        expect(second.radarr.status).toBe('ok');
        expect(second.radarr.missingInLumastraCount).toBe(1);
    });

    it.each([401, 403])('reports HTTP %i as rejected_key', async (httpStatus) => {
        sonarr.getOrThrow.mockRejectedValue(new arrErrors.ArrApiError('nope', httpStatus));
        const report = await loadArrDriftReport();
        expect(report.sonarr.status).toBe('rejected_key');
        expect(report.radarr.status).toBe('ok');
    });

    it('treats a network error and a non-list answer as unreachable', async () => {
        radarr.getOrThrow.mockRejectedValue(new arrErrors.ArrApiError('ECONNREFUSED', null));
        sonarr.getOrThrow.mockResolvedValue({ not: 'a list' });
        const report = await loadArrDriftReport();
        expect(report.radarr.status).toBe('unreachable');
        expect(report.sonarr.status).toBe('unreachable');
    });

    it('reports a service that exceeds the upstream deadline as unreachable', async () => {
        vi.useFakeTimers();
        radarr.getOrThrow.mockReturnValue(new Promise(() => {}));
        const pending = loadArrDriftReport();
        await vi.advanceTimersByTimeAsync(ARR_DRIFT_DEADLINE_MS + 1);
        const report = await pending;
        expect(report.radarr.status).toBe('unreachable');
        expect(report.sonarr.status).toBe('ok');
    });

    it('a library failure is library_error for that service only, and is not cached', async () => {
        radarr.getOrThrow.mockResolvedValue([movie(1, 1, true)]);
        sonarr.getOrThrow.mockResolvedValue([series(1, 2, 3)]);
        playable.get.mockImplementation(async (_s, _p, type: string) => {
            if (type === 'movie') throw new Error('db down');
            return new Map();
        });
        const first = await loadArrDriftReport();
        expect(first.radarr.status).toBe('library_error');
        expect(first.sonarr.status).toBe('ok');
        expect(first.sonarr.missingInLumastraCount).toBe(1);

        library({});
        const second = await loadArrDriftReport();
        expect(second.radarr.status).toBe('ok');
    });

    it('a slow library lookup is not cut off by the upstream deadline', async () => {
        vi.useFakeTimers();
        radarr.getOrThrow.mockResolvedValue([movie(1, 1, false)]);
        playable.get.mockImplementation(
            () =>
                new Promise((resolve) =>
                    setTimeout(() => resolve(new Map([['1', 0]])), ARR_DRIFT_DEADLINE_MS * 2),
                ),
        );
        const pending = loadArrDriftReport();
        await vi.advanceTimersByTimeAsync(ARR_DRIFT_DEADLINE_MS * 2 + 1);
        const report = await pending;
        expect(report.radarr.status).toBe('ok');
        expect(report.radarr.missingInArrCount).toBe(1);
    });

    it('reports library_error when there is no database handle', async () => {
        radarr.getOrThrow.mockResolvedValue([movie(1, 1, true)]);
        db.getDb.mockReturnValue(null);
        const report = await loadArrDriftReport();
        expect(report.radarr.status).toBe('library_error');
    });
});

describe('cache and refresh', () => {
    it('reuses a good report; the TTL counts from completion', async () => {
        vi.useFakeTimers();
        radarr.getOrThrow.mockResolvedValue([movie(1, 1, true)]);
        const a = await loadArrDriftReport();
        const b = await loadArrDriftReport();
        expect(b).toBe(a);
        expect(radarr.getOrThrow).toHaveBeenCalledTimes(1);
        expect(sonarr.getOrThrow).toHaveBeenCalledWith('/api/v3/series');
        await vi.advanceTimersByTimeAsync(ARR_DRIFT_CACHE_TTL_MS + 1);
        await loadArrDriftReport();
        expect(radarr.getOrThrow).toHaveBeenCalledTimes(2);
    });

    it('a forced refresh recomputes, but only once per interval for everyone', async () => {
        vi.useFakeTimers();
        radarr.getOrThrow.mockResolvedValue([]);
        await loadArrDriftReport();
        await vi.advanceTimersByTimeAsync(ARR_DRIFT_REFRESH_MIN_INTERVAL_MS + 1);
        await loadArrDriftReport({ force: true });
        expect(radarr.getOrThrow).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1_000);
        await loadArrDriftReport({ force: true });
        expect(radarr.getOrThrow).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(ARR_DRIFT_REFRESH_MIN_INTERVAL_MS);
        await loadArrDriftReport({ force: true });
        expect(radarr.getOrThrow).toHaveBeenCalledTimes(3);
    });

    it('concurrent callers share one computation', async () => {
        const [a, b] = await Promise.all([
            loadArrDriftReport(),
            loadArrDriftReport({ force: true }),
        ]);
        expect(a).toBe(b);
        expect(radarr.getOrThrow).toHaveBeenCalledTimes(1);
    });

    it('cuts a long list at the display limit but keeps the full count', async () => {
        radarr.getOrThrow.mockResolvedValue(
            Array.from({ length: 620 }, (_, i) => movie(i + 1, i + 1, true)),
        );
        const report = await loadArrDriftReport();
        expect(report.radarr.missingInLumastraCount).toBe(620);
        expect(report.radarr.missingInLumastra).toHaveLength(500);
    });
});

describe('read-only', () => {
    it('only ever touches isConfigured and getOrThrow, and requests only the two list paths', async () => {
        radarr.getOrThrow.mockResolvedValue([movie(1, 1, true)]);
        sonarr.getOrThrow.mockResolvedValue([series(1, 2, 3)]);
        await loadArrDriftReport();
        expect([...touched].sort()).toEqual(['getOrThrow', 'isConfigured']);
        expect(radarr.getOrThrow.mock.calls).toEqual([['/api/v3/movie']]);
        expect(sonarr.getOrThrow.mock.calls).toEqual([['/api/v3/series']]);
    });
});

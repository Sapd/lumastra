// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cfg = vi.hoisted(() => ({
    SONARR_EXTERNAL_URL: 'https://sonarr.example.com',
    RADARR_EXTERNAL_URL: 'https://radarr.example.com/',
    PUBLIC_REQUESTURL: 'https://seerr.example.com',
}));
const radarr = vi.hoisted(() => ({ isConfigured: vi.fn(), getOrThrow: vi.fn() }));
const sonarr = vi.hoisted(() => ({ isConfigured: vi.fn(), getOrThrow: vi.fn() }));
const seerr = vi.hoisted(() => ({ isConfigured: vi.fn(), getMediaByTmdbId: vi.fn() }));

vi.mock('$lib/server/config.js', () => ({ config: cfg }));
vi.mock('$lib/server/jellyseerr.js', () => ({ jellyseerrClient: seerr }));
vi.mock('$lib/server/sonarr.js', () => ({ radarrClient: radarr, sonarrClient: sonarr }));

const { _resetArrTitleCache, buildExternalLink, loadArrTitleInfo, queueProgressPercent } =
    await import('./arr-admin-title.service.js');

type Route = (path: string, query?: Record<string, unknown>) => unknown;
/** Route table per service; a thrown Error simulates an outage. */
function serve(client: { getOrThrow: ReturnType<typeof vi.fn> }, routes: Record<string, Route>) {
    client.getOrThrow.mockImplementation(async (path: string, query?: Record<string, unknown>) => {
        const route = routes[path];
        if (!route) throw new Error(`unexpected ${path}`);
        return route(path, query);
    });
}

const movie = { id: 7, tmdbId: 603, monitored: true, hasFile: false, qualityProfileId: 4 };
const radarrRoutes = (over: Record<string, Route> = {}): Record<string, Route> => ({
    '/api/v3/movie': () => [movie],
    '/api/v3/qualityprofile': () => [{ id: 4, name: 'HD-1080p' }],
    '/api/v3/queue': () => ({ records: [{ movieId: 7, size: 200, sizeleft: 100 }] }),
    ...over,
});

const series = {
    id: 11,
    tvdbId: 81189,
    tmdbId: 1396,
    titleSlug: 'breaking-bad',
    monitored: true,
    qualityProfileId: 2,
    statistics: { episodeFileCount: 12, totalEpisodeCount: 24, episodeCount: 20 },
};
const sonarrRoutes = (over: Record<string, Route> = {}): Record<string, Route> => ({
    '/api/v3/series': () => [series],
    '/api/v3/qualityprofile': () => [{ id: 2, name: 'Any' }],
    '/api/v3/queue': () => ({ records: [{ seriesId: 11, size: 100, sizeleft: 75 }] }),
    ...over,
});

beforeEach(() => {
    vi.clearAllMocks();
    _resetArrTitleCache();
    cfg.SONARR_EXTERNAL_URL = 'https://sonarr.example.com';
    cfg.RADARR_EXTERNAL_URL = 'https://radarr.example.com/';
    cfg.PUBLIC_REQUESTURL = 'https://seerr.example.com';
    radarr.isConfigured.mockReturnValue(true);
    sonarr.isConfigured.mockReturnValue(true);
    seerr.isConfigured.mockReturnValue(true);
    seerr.getMediaByTmdbId.mockResolvedValue(null);
    serve(radarr, radarrRoutes());
    serve(sonarr, sonarrRoutes());
});
afterEach(() => vi.useRealTimers());

describe('buildExternalLink', () => {
    it('joins base and path without doubling slashes', () => {
        expect(buildExternalLink('https://x.example.com/', '/movie/1')).toBe(
            'https://x.example.com/movie/1',
        );
        expect(buildExternalLink('https://x.example.com/arr/', '/movie/1')).toBe(
            'https://x.example.com/arr/movie/1',
        );
    });
    it.each(['', 'not a url', 'javascript:alert(1)', '//evil.example'])('refuses %j', (base) => {
        expect(buildExternalLink(base, '/movie/1')).toBeNull();
    });
});

describe('queueProgressPercent', () => {
    it('is null with nothing queued', () => {
        expect(queueProgressPercent([])).toBeNull();
    });
    it('is null (unknown) when the queued items have no size, never 0 or 100', () => {
        expect(queueProgressPercent([{ size: 0, sizeleft: 0 }])).toBeNull();
        expect(queueProgressPercent([{}])).toBeNull();
    });
    it('aggregates records and never reports 100 while bytes remain', () => {
        expect(
            queueProgressPercent([
                { size: 100, sizeleft: 50 },
                { size: 100, sizeleft: 50 },
            ]),
        ).toBe(50);
        expect(queueProgressPercent([{ size: 1000, sizeleft: 1 }])).toBe(99);
    });
});

describe('loadArrTitleInfo (movie)', () => {
    it('returns the Radarr link, profile name, monitored, file and progress', async () => {
        const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(info.service).toBe('radarr');
        expect(info.status).toBe('ok');
        expect(info.links).toEqual({
            sonarr: null,
            radarr: 'https://radarr.example.com/movie/603',
            seerr: 'https://seerr.example.com/movie/603',
        });
        expect(info.state).toEqual({
            service: 'radarr',
            monitored: true,
            qualityProfile: 'HD-1080p',
            hasFile: false,
            episodeFileCount: null,
            episodeCount: null,
            progressPercent: 50,
            progressUnavailable: false,
        });
    });

    it('asks the queue for this movie only', async () => {
        await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(radarr.getOrThrow).toHaveBeenCalledWith(
            '/api/v3/queue',
            expect.objectContaining({ movieIds: 7 }),
        );
    });

    it('ignores queue records of other movies if the filter was not honoured', async () => {
        serve(
            radarr,
            radarrRoutes({
                '/api/v3/queue': () => ({ records: [{ movieId: 8, size: 100, sizeleft: 0 }] }),
            }),
        );
        const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(info.state?.progressPercent).toBeNull();
        expect(info.state?.progressUnavailable).toBe(false);
    });

    it('reports not_found when Radarr has no such movie, but still links Seerr', async () => {
        serve(radarr, radarrRoutes({ '/api/v3/movie': () => [] }));
        const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(info.status).toBe('not_found');
        expect(info.state).toBeNull();
        expect(info.links.radarr).toBeNull();
        expect(info.links.seerr).toBe('https://seerr.example.com/movie/603');
    });

    it('reports unreachable, not not_found, when Radarr is down', async () => {
        serve(
            radarr,
            radarrRoutes({
                '/api/v3/movie': () => {
                    throw new Error('ECONNREFUSED');
                },
            }),
        );
        const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(info.status).toBe('unreachable');
        expect(info.state).toBeNull();
    });

    it('reports not_configured when Radarr is not set up', async () => {
        radarr.isConfigured.mockReturnValue(false);
        const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(info.status).toBe('not_configured');
    });

    it('a failed queue read is "progress unavailable", not an empty queue', async () => {
        serve(
            radarr,
            radarrRoutes({
                '/api/v3/queue': () => {
                    throw new Error('boom');
                },
            }),
        );
        const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(info.status).toBe('ok');
        expect(info.state?.progressPercent).toBeNull();
        expect(info.state?.progressUnavailable).toBe(true);
    });

    it('a failed profile read leaves the profile empty but keeps the state', async () => {
        serve(
            radarr,
            radarrRoutes({
                '/api/v3/qualityprofile': () => {
                    throw new Error('boom');
                },
            }),
        );
        const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(info.status).toBe('ok');
        expect(info.state?.qualityProfile).toBeNull();
    });

    it('coerces upstream truthy/falsy values to booleans', async () => {
        serve(
            radarr,
            radarrRoutes({
                '/api/v3/movie': () => [{ ...movie, monitored: 1, hasFile: undefined }],
            }),
        );
        const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(info.state?.monitored).toBe(true);
        expect(info.state?.hasFile).toBe(false);
    });

    it('omits the Radarr link when its External URL is unset or unsafe but keeps the state', async () => {
        for (const bad of ['', '//evil.example', 'javascript:alert(1)']) {
            cfg.RADARR_EXTERNAL_URL = bad;
            const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
            expect(info.links.radarr).toBeNull();
            expect(info.status).toBe('ok');
        }
    });

    it('builds the Seerr link from the public URL alone, with no Seerr API lookup', async () => {
        seerr.isConfigured.mockReturnValue(false);
        const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(info.links.seerr).toBe('https://seerr.example.com/movie/603');
        expect(seerr.getMediaByTmdbId).not.toHaveBeenCalled();
    });

    it('has no Seerr link when its URL is unset or unsafe', async () => {
        for (const bad of ['', '//evil.example']) {
            cfg.PUBLIC_REQUESTURL = bad;
            const info = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
            expect(info.links.seerr).toBeNull();
        }
    });
});

describe('loadArrTitleInfo (series)', () => {
    it('uses the given tvdb id, links by title slug and counts episodes', async () => {
        const info = await loadArrTitleInfo({ mediaType: 'tv', tmdbId: 1396, tvdbId: 81189 });
        expect(info.service).toBe('sonarr');
        expect(info.links.sonarr).toBe('https://sonarr.example.com/series/breaking-bad');
        expect(info.links.seerr).toBe('https://seerr.example.com/tv/1396');
        expect(info.state).toEqual({
            service: 'sonarr',
            monitored: true,
            qualityProfile: 'Any',
            hasFile: true,
            episodeFileCount: 12,
            episodeCount: 24,
            progressPercent: 25,
            progressUnavailable: false,
        });
    });

    it('runs the Seerr lookup and the Sonarr lookup together', async () => {
        const order: string[] = [];
        seerr.getMediaByTmdbId.mockImplementation(async () => {
            order.push('seerr-start');
            await Promise.resolve();
            order.push('seerr-end');
            return { externalIds: { tvdbId: 81189 } };
        });
        sonarr.getOrThrow.mockImplementation(async (path: string) => {
            if (path === '/api/v3/series') order.push('sonarr');
            return sonarrRoutes()[path]!(path);
        });
        await loadArrTitleInfo({ mediaType: 'tv', tmdbId: 1396, tvdbId: 81189 });
        expect(order.slice(0, 2)).toEqual(['seerr-start', 'sonarr']);
    });

    it('prefers the tvdb id Seerr resolved over the client-supplied one', async () => {
        seerr.getMediaByTmdbId.mockResolvedValue({ externalIds: { tvdbId: 81189 } });
        await loadArrTitleInfo({ mediaType: 'tv', tmdbId: 1396, tvdbId: 999 });
        const calls = sonarr.getOrThrow.mock.calls.filter((c) => c[0] === '/api/v3/series');
        expect(calls.map((c) => c[1])).toContainEqual({ tvdbId: 81189 });
    });

    it('falls back to the tvdb id Seerr knows when the client sent none', async () => {
        seerr.getMediaByTmdbId.mockResolvedValue({ externalIds: { tvdbId: 81189 } });
        const info = await loadArrTitleInfo({ mediaType: 'tv', tmdbId: 1396 });
        expect(info.status).toBe('ok');
    });

    it('does not show a series whose own tmdb id disagrees with the title', async () => {
        const info = await loadArrTitleInfo({ mediaType: 'tv', tmdbId: 5555, tvdbId: 81189 });
        expect(info.status).toBe('not_found');
        expect(info.state).toBeNull();
    });

    it('reports not_found when no tvdb id can be determined', async () => {
        const info = await loadArrTitleInfo({ mediaType: 'tv', tmdbId: 1396 });
        expect(info.status).toBe('not_found');
        expect(sonarr.getOrThrow).not.toHaveBeenCalledWith('/api/v3/series', expect.anything());
    });

    it('reports unreachable when Sonarr is down', async () => {
        serve(
            sonarr,
            sonarrRoutes({
                '/api/v3/series': () => {
                    throw new Error('timeout');
                },
            }),
        );
        const info = await loadArrTitleInfo({ mediaType: 'tv', tmdbId: 1396, tvdbId: 81189 });
        expect(info.status).toBe('unreachable');
    });

    it('shows no episode count when Sonarr sent no statistics', async () => {
        serve(
            sonarr,
            sonarrRoutes({ '/api/v3/series': () => [{ ...series, statistics: undefined }] }),
        );
        const info = await loadArrTitleInfo({ mediaType: 'tv', tmdbId: 1396, tvdbId: 81189 });
        expect(info.state).toMatchObject({
            hasFile: false,
            episodeFileCount: null,
            episodeCount: null,
        });
    });
});

describe('deadline and cache', () => {
    it('answers unreachable after about 5 s when a service hangs', async () => {
        vi.useFakeTimers();
        serve(radarr, radarrRoutes({ '/api/v3/movie': () => new Promise(() => {}) }));
        const pending = loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        await vi.advanceTimersByTimeAsync(5_001);
        const info = await pending;
        expect(info.status).toBe('unreachable');
        expect(info.links.seerr).toBe('https://seerr.example.com/movie/603');
    });

    it('caches profiles and the queue for 30 s and dedupes concurrent loads', async () => {
        vi.useFakeTimers();
        await Promise.all([
            loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 }),
            loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 }),
        ]);
        const count = (p: string) => radarr.getOrThrow.mock.calls.filter((c) => c[0] === p).length;
        expect(count('/api/v3/qualityprofile')).toBe(1);
        expect(count('/api/v3/queue')).toBe(1);

        await vi.advanceTimersByTimeAsync(10_000);
        await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(count('/api/v3/qualityprofile')).toBe(1);

        await vi.advanceTimersByTimeAsync(25_000);
        await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(count('/api/v3/qualityprofile')).toBe(2);
        expect(count('/api/v3/queue')).toBe(2);
    });

    it('does not cache a failed queue read', async () => {
        let fail = true;
        serve(
            radarr,
            radarrRoutes({
                '/api/v3/queue': () => {
                    if (fail) throw new Error('boom');
                    return { records: [{ movieId: 7, size: 100, sizeleft: 50 }] };
                },
            }),
        );
        const first = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(first.state?.progressUnavailable).toBe(true);
        fail = false;
        const second = await loadArrTitleInfo({ mediaType: 'movie', tmdbId: 603 });
        expect(second.state?.progressPercent).toBe(50);
    });
});

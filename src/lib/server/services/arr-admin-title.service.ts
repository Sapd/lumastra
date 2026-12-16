// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Read-only view of one title in Sonarr, Radarr and Seerr for the admin title
 * modal: "Open in" links and the Sonarr/Radarr state. Nothing here writes to
 * those services, and API keys and internal URLs never leave the server.
 */

import { config } from '$lib/server/config.js';
import { jellyseerrClient } from '$lib/server/jellyseerr.js';
import {
    radarrClient,
    sonarrClient,
    type ArrQualityProfile,
    type RadarrMovie,
    type SonarrSeries,
} from '$lib/server/sonarr.js';
import { computePercentage } from '$lib/server/services/request-status/progress.js';
import { safeHttpBase } from '$lib/shared/safe-http-base.js';
import { encodePathSegment, isSafePathSegment } from '$lib/server/utils/upstream-path.js';
import type {
    ArrServiceStatus,
    ArrTitleResponse,
    ArrTitleState,
} from '$lib/schemas/admin-arr-title.js';

export interface ArrTitleQuery {
    mediaType: 'movie' | 'tv';
    tmdbId: number;
    tvdbId?: number;
}

/** Overall budget for one lookup; a slower service is reported as unreachable. */
export const ARR_TITLE_DEADLINE_MS = 5_000;
/** Quality profiles and queue snapshots change slowly; the modal may be opened repeatedly. */
export const ARR_TITLE_CACHE_TTL_MS = 30_000;

// ---------------------------------------------------------------------------
// Small TTL cache with in-flight dedupe. Failures are never cached.
// ---------------------------------------------------------------------------

const cache = new Map<string, { expiresAt: number; value: Promise<unknown> }>();

export function _resetArrTitleCache(): void {
    cache.clear();
}

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now) return hit.value as Promise<T>;
    const value = load().catch((error: unknown) => {
        if (cache.get(key)?.value === value) cache.delete(key);
        throw error;
    });
    cache.set(key, { expiresAt: now + ARR_TITLE_CACHE_TTL_MS, value });
    return value;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Join an External URL and a path; null unless the base is a plain http(s) URL. */
export function buildExternalLink(base: string, path: string): string | null {
    const safe = safeHttpBase(base);
    return safe ? `${safe}${path}` : null;
}

/**
 * Aggregate queue records into one percentage. Null when nothing is queued or
 * the queued items report no size (unknown is not 0 %, and not 100 %).
 */
export function queueProgressPercent(
    records: ReadonlyArray<{ size?: number; sizeleft?: number }>,
): number | null {
    if (records.length === 0) return null;
    const total = records.reduce((sum, r) => sum + (Number(r.size) || 0), 0);
    if (!(total > 0)) return null;
    const remaining = records.reduce((sum, r) => sum + (Number(r.sizeleft) || 0), 0);
    return computePercentage(total, remaining);
}

type LookupResult<T> =
    | { kind: 'ok'; value: T }
    | { kind: 'not_found' }
    | { kind: 'unreachable' }
    | { kind: 'not_configured' };

function isConfiguredFor(service: 'sonarr' | 'radarr'): boolean {
    return (service === 'sonarr' ? sonarrClient : radarrClient).isConfigured();
}

async function lookup<T>(load: () => Promise<T | undefined>): Promise<LookupResult<T>> {
    try {
        const value = await load();
        return value === undefined ? { kind: 'not_found' } : { kind: 'ok', value };
    } catch {
        return { kind: 'unreachable' };
    }
}

async function lookupMovie(tmdbId: number): Promise<LookupResult<RadarrMovie>> {
    if (!isConfiguredFor('radarr')) return { kind: 'not_configured' };
    return lookup(async () => {
        const movies = await radarrClient.getOrThrow<RadarrMovie[]>('/api/v3/movie', { tmdbId });
        return Array.isArray(movies) ? movies.find((m) => m.tmdbId === tmdbId) : undefined;
    });
}

async function lookupSeries(tvdbId: number, tmdbId: number): Promise<LookupResult<SonarrSeries>> {
    if (!isConfiguredFor('sonarr')) return { kind: 'not_configured' };
    return lookup(async () => {
        const matches = await sonarrClient.getOrThrow<SonarrSeries[]>('/api/v3/series', {
            tvdbId,
        });
        const series = Array.isArray(matches)
            ? matches.find((s) => s.tvdbId === tvdbId)
            : undefined;
        // A client-supplied tvdb id that points at another show must not be shown as this one.
        if (series?.tmdbId && series.tmdbId !== tmdbId) return undefined;
        return series;
    });
}

async function profileName(
    service: 'sonarr' | 'radarr',
    profileId: number | undefined,
): Promise<string | null> {
    if (profileId === undefined) return null;
    try {
        const profiles = await cached(`${service}:profiles`, () =>
            (service === 'sonarr' ? sonarrClient : radarrClient).getOrThrow<ArrQualityProfile[]>(
                '/api/v3/qualityprofile',
            ),
        );
        return (
            (Array.isArray(profiles) ? profiles : []).find((p) => p.id === profileId)?.name ?? null
        );
    } catch {
        return null;
    }
}

/** Queue records for one title, or null when the queue could not be read. */
async function queueRecords(
    service: 'sonarr' | 'radarr',
    id: number,
): Promise<ReadonlyArray<{ size?: number; sizeleft?: number }> | null> {
    try {
        return await cached(`${service}:queue:${id}`, async () => {
            if (service === 'radarr') {
                const queue = await radarrClient.getOrThrow<{
                    records?: Array<{ movieId?: number; size?: number; sizeleft?: number }>;
                }>('/api/v3/queue', { movieIds: id, pageSize: 200, includeMovie: false });
                return (queue.records ?? []).filter((r) => r.movieId === id);
            }
            const queue = await sonarrClient.getOrThrow<{
                records?: Array<{ seriesId?: number; size?: number; sizeleft?: number }>;
            }>('/api/v3/queue', {
                seriesIds: id,
                pageSize: 200,
                includeSeries: false,
                includeEpisode: false,
            });
            return (queue.records ?? []).filter((r) => r.seriesId === id);
        });
    } catch {
        return null;
    }
}

async function movieState(movie: RadarrMovie): Promise<ArrTitleState> {
    const [qualityProfile, queue] = await Promise.all([
        profileName('radarr', movie.qualityProfileId),
        queueRecords('radarr', movie.id),
    ]);
    return {
        service: 'radarr',
        monitored: !!movie.monitored,
        qualityProfile,
        hasFile: !!movie.hasFile,
        episodeFileCount: null,
        episodeCount: null,
        progressPercent: queue ? queueProgressPercent(queue) : null,
        progressUnavailable: queue === null,
    };
}

async function seriesState(series: SonarrSeries): Promise<ArrTitleState> {
    const [qualityProfile, queue] = await Promise.all([
        profileName('sonarr', series.qualityProfileId),
        queueRecords('sonarr', series.id),
    ]);
    const files = Number(series.statistics?.episodeFileCount);
    const total = Number(series.statistics?.totalEpisodeCount ?? series.statistics?.episodeCount);
    const known =
        series.statistics !== undefined && Number.isFinite(files) && Number.isFinite(total);
    return {
        service: 'sonarr',
        monitored: !!series.monitored,
        qualityProfile,
        hasFile: known && files > 0,
        episodeFileCount: known ? Math.max(0, Math.trunc(files)) : null,
        episodeCount: known ? Math.max(0, Math.trunc(total)) : null,
        progressPercent: queue ? queueProgressPercent(queue) : null,
        progressUnavailable: queue === null,
    };
}

/** tvdb id Seerr knows for a series; undefined when Seerr is unconfigured or has none. */
async function seerrTvdbId(tmdbId: number): Promise<number | undefined> {
    if (!jellyseerrClient.isConfigured()) return undefined;
    const details = await jellyseerrClient.getMediaByTmdbId(tmdbId, 'tv');
    const tvdb = details?.externalIds?.tvdbId ?? details?.tvdbId;
    return typeof tvdb === 'number' && Number.isInteger(tvdb) && tvdb > 0 ? tvdb : undefined;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

interface ArrPart {
    status: ArrServiceStatus;
    state: ArrTitleState | null;
    link: string | null;
}

const NOT_FOUND: ArrPart = { status: 'not_found', state: null, link: null };

async function loadArrPart(query: ArrTitleQuery): Promise<ArrPart> {
    if (query.mediaType === 'movie') {
        const found = await lookupMovie(query.tmdbId);
        if (found.kind !== 'ok') return { ...NOT_FOUND, status: found.kind };
        const base = safeHttpBase(config.RADARR_EXTERNAL_URL);
        return {
            status: 'ok',
            state: await movieState(found.value),
            link: base ? `${base}/movie/${encodePathSegment(query.tmdbId)}` : null,
        };
    }

    // Seerr's tvdb id is the better source; the client-supplied one is looked up
    // in parallel so the common case costs one round trip.
    const [seerrTvdb, first] = await Promise.all([
        seerrTvdbId(query.tmdbId),
        query.tvdbId === undefined
            ? Promise.resolve<LookupResult<SonarrSeries> | null>(null)
            : lookupSeries(query.tvdbId, query.tmdbId),
    ]);
    const tvdbId = seerrTvdb ?? query.tvdbId;
    if (tvdbId === undefined) {
        return { ...NOT_FOUND, status: isConfiguredFor('sonarr') ? 'not_found' : 'not_configured' };
    }
    const found =
        tvdbId === query.tvdbId && first ? first : await lookupSeries(tvdbId, query.tmdbId);
    if (found.kind !== 'ok') return { ...NOT_FOUND, status: found.kind };
    const base = safeHttpBase(config.SONARR_EXTERNAL_URL);
    return {
        status: 'ok',
        state: await seriesState(found.value),
        link:
            base && found.value.titleSlug && isSafePathSegment(found.value.titleSlug)
                ? `${base}/series/${encodePathSegment(found.value.titleSlug)}`
                : null,
    };
}

export async function loadArrTitleInfo(query: ArrTitleQuery): Promise<ArrTitleResponse> {
    const service = query.mediaType === 'movie' ? 'radarr' : 'sonarr';
    // The Seerr link needs no Seerr API call: the title page exists for any TMDB id.
    const seerrBase = safeHttpBase(config.PUBLIC_REQUESTURL);
    const seerr = seerrBase
        ? `${seerrBase}/${encodePathSegment(query.mediaType)}/${encodePathSegment(query.tmdbId)}`
        : null;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<ArrPart>((resolve) => {
        timer = setTimeout(
            () => resolve({ status: 'unreachable', state: null, link: null }),
            ARR_TITLE_DEADLINE_MS,
        );
    });
    const part = await Promise.race([
        loadArrPart(query).catch((): ArrPart => ({
            status: 'unreachable',
            state: null,
            link: null,
        })),
        deadline,
    ]).finally(() => clearTimeout(timer));

    return {
        links: {
            sonarr: service === 'sonarr' ? part.link : null,
            radarr: service === 'radarr' ? part.link : null,
            seerr,
        },
        service,
        status: part.status,
        state: part.state,
    };
}

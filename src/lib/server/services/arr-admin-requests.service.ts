// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Admin view of the Seerr requests waiting for a decision, and approve/decline.
 * Seerr stays the source of truth: nothing is stored here, and the API key
 * never leaves the server.
 */

import {
    jellyseerrClient,
    type JellyseerrRequest,
    type JellyseerrSearchResult,
    type RequestDecisionResult,
} from '$lib/server/jellyseerr.js';
import { Logger } from '$lib/server/utils/logger.js';
import type { ArrPendingRequest } from '$lib/schemas/admin-arr-requests.js';

const logger = Logger.for('ArrAdminRequests');

/** Title lookups run a few at a time so a long queue does not open a burst of connections. */
const LOOKUP_CONCURRENCY = 5;
/** After this the remaining rows are returned without a title. */
const LOOKUP_DEADLINE_MS = 10_000;
/** A looked-up title is reused for this long; a failed lookup is never remembered. */
const DETAILS_TTL_MS = 10 * 60_000;
/** Bound for the cache: a household queue is far smaller. */
const DETAILS_CACHE_MAX = 500;

type MediaKind = 'movie' | 'tv';
type Details = JellyseerrSearchResult;

interface CacheEntry {
    at: number;
    value: Details | null;
    inflight?: Promise<Details | null>;
}

const detailsCache = new Map<string, CacheEntry>();

/** Test hook: forget every cached title. */
export function resetArrRequestDetailsCache(): void {
    detailsCache.clear();
}

export type PendingRequestsOutcome =
    | { ok: true; items: ArrPendingRequest[]; truncated: boolean; titlesIncomplete: boolean }
    | { ok: false; reason: 'unavailable' };

function lookupDetails(type: MediaKind, tmdbId: number): Promise<Details | null> {
    const key = `${type}:${tmdbId}`;
    const hit = detailsCache.get(key);
    if (hit?.inflight) return hit.inflight;
    if (hit?.value && Date.now() - hit.at < DETAILS_TTL_MS) return Promise.resolve(hit.value);

    const inflight = jellyseerrClient
        .getMediaByTmdbId(tmdbId, type)
        .catch(() => null)
        .then((value) => {
            if (value) {
                if (detailsCache.size >= DETAILS_CACHE_MAX) {
                    const oldest = detailsCache.keys().next().value;
                    if (oldest !== undefined) detailsCache.delete(oldest);
                }
                detailsCache.set(key, { at: Date.now(), value });
            } else {
                detailsCache.delete(key);
            }
            return value;
        });
    detailsCache.set(key, { at: hit?.at ?? 0, value: hit?.value ?? null, inflight });
    return inflight;
}

function nonEmpty(value: unknown): string | null {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function positiveInt(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function mediaKindOf(req: JellyseerrRequest): MediaKind | null {
    const type = req.type ?? req.media?.mediaType;
    return type === 'movie' || type === 'tv' ? type : null;
}

function yearOf(date: string | null): number | null {
    const year = date ? Number.parseInt(date.slice(0, 4), 10) : Number.NaN;
    return Number.isInteger(year) && year > 0 ? year : null;
}

/** Title, release date and poster the list response already carries, if any. */
function embeddedInfo(req: JellyseerrRequest) {
    return {
        title: nonEmpty(req.mediaInfo?.title) ?? nonEmpty(req.mediaInfo?.name),
        date: nonEmpty(req.mediaInfo?.releaseDate) ?? nonEmpty(req.mediaInfo?.firstAirDate),
        hasPoster: Boolean(nonEmpty(req.mediaInfo?.posterPath)),
    };
}

/**
 * One list row, tolerant of what Seerr leaves out. Returns null for a row that
 * cannot be shown or decided at all (no usable id or media type).
 */
export function toItem(req: JellyseerrRequest, details: Details | null): ArrPendingRequest | null {
    const id = positiveInt(req?.id);
    const type = req ? mediaKindOf(req) : null;
    if (id === null || type === null) return null;

    const embedded = embeddedInfo(req);
    const tmdbId = positiveInt(req.media?.tmdbId);
    const title =
        nonEmpty(details?.title) ?? nonEmpty(details?.name) ?? embedded.title ?? null;
    const date = nonEmpty(details?.releaseDate) ?? nonEmpty(details?.firstAirDate) ?? embedded.date;
    const hasPoster = Boolean(nonEmpty(details?.posterPath)) || embedded.hasPoster;
    const seasons = Array.isArray(req.seasons)
        ? req.seasons
              .map((s) => s?.seasonNumber)
              .filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0)
        : [];
    const requester = req.requestedBy;

    return {
        id,
        mediaType: type,
        title,
        year: yearOf(date),
        // Seerr ids are TMDB ids, whatever the instance's primary provider is.
        posterUrl: hasPoster && tmdbId !== null ? `/api/image/tmdb:${tmdbId}:${type}/poster` : null,
        seasons: type === 'tv' ? seasons : [],
        requestedBy:
            nonEmpty(requester?.displayName) ??
            nonEmpty(requester?.username) ??
            nonEmpty(requester?.email) ??
            '',
        requestedAt: nonEmpty(req.createdAt) ?? '',
        is4k: req.is4k === true,
    };
}

/**
 * Look up the rows that carry no title yet, a few at a time, until all are done
 * or the deadline passes. Lookups still running at the deadline finish into the
 * cache for the next call.
 */
async function loadMissingDetails(
    wanted: Array<{ index: number; type: MediaKind; tmdbId: number }>,
): Promise<Map<number, Details | null>> {
    const results = new Map<number, Details | null>();
    let expired = false;
    let cursor = 0;

    const worker = async (): Promise<void> => {
        while (!expired && cursor < wanted.length) {
            const job = wanted[cursor++];
            const details = await lookupDetails(job.type, job.tmdbId);
            if (!expired) results.set(job.index, details);
        }
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
            expired = true;
            resolve();
        }, LOOKUP_DEADLINE_MS);
    });
    try {
        await Promise.race([
            Promise.all(Array.from({ length: LOOKUP_CONCURRENCY }, () => worker())),
            deadline,
        ]);
    } finally {
        clearTimeout(timer);
        expired = true;
    }
    return results;
}

export async function listPendingRequests(): Promise<PendingRequestsOutcome> {
    const listed = await jellyseerrClient.getPendingRequestsForReview();
    if (listed === null) return { ok: false, reason: 'unavailable' };

    const wanted: Array<{ index: number; type: MediaKind; tmdbId: number }> = [];
    listed.requests.forEach((req, index) => {
        const type = req ? mediaKindOf(req) : null;
        const tmdbId = positiveInt(req?.media?.tmdbId);
        if (type === null || tmdbId === null) return;
        const embedded = embeddedInfo(req);
        // Only rows whose list entry already names the title and has its poster skip the lookup.
        if (embedded.title && embedded.hasPoster) return;
        wanted.push({ index, type, tmdbId });
    });
    const details = await loadMissingDetails(wanted);

    const items: ArrPendingRequest[] = [];
    listed.requests.forEach((req, index) => {
        try {
            const item = toItem(req, details.get(index) ?? null);
            if (item) items.push(item);
            else logger.warn('Skipped a pending request Seerr listed without a usable id or type');
        } catch (error) {
            logger.warn('Skipped a pending request that could not be read', {
                requestId: req?.id,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    });

    return {
        ok: true,
        items,
        truncated: listed.truncated,
        titlesIncomplete: items.some((item) => item.title === null),
    };
}

export async function decideRequest(
    requestId: number,
    decision: 'approve' | 'decline',
): Promise<RequestDecisionResult> {
    const result =
        decision === 'approve'
            ? await jellyseerrClient.approveRequest(requestId)
            : await jellyseerrClient.declineRequest(requestId);
    // The request is no longer pending (or Seerr says it already was not): the nav
    // badge must not keep counting it for up to a minute.
    if (result.success || result.reason === 'not_pending') invalidatePendingRequestCount();
    return result;
}

// ---------------------------------------------------------------------------
// Pending count (admin nav badge)
// ---------------------------------------------------------------------------

/** The count is reused this long, so a busy admin UI never hammers Seerr. */
const COUNT_TTL_MS = 60_000;
/** A failed read is retried sooner. */
const COUNT_FAILURE_TTL_MS = 15_000;
/** A Seerr that never answers must not hold every caller forever. */
const COUNT_TIMEOUT_MS = 8_000;

export interface PendingRequestCount {
    count: number;
    /** Seerr listed more than we read: the real number is at least `count`. */
    truncated: boolean;
}

interface CountCacheEntry {
    at: number;
    ttl: number;
    value: PendingRequestCount | null;
}

let countCache: CountCacheEntry | null = null;
let countInflight: Promise<PendingRequestCount | null> | null = null;
/** Bumped on invalidation so a read that started before it cannot repopulate the cache. */
let countGeneration = 0;

/** Forget the cached count (after a decision, and in tests). */
export function invalidatePendingRequestCount(): void {
    countCache = null;
    countInflight = null;
    countGeneration += 1;
}

/** Test hook. */
export const resetPendingCountCache = invalidatePendingRequestCount;

async function readPendingCount(): Promise<PendingRequestCount | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), COUNT_TIMEOUT_MS);
    });
    try {
        return await Promise.race([
            jellyseerrClient
                .getPendingRequestsForReview()
                .then((listed): PendingRequestCount | null =>
                    listed === null
                        ? null
                        : {
                              // The rows the Requests page lists: same mapping, without title lookups.
                              count: listed.requests.filter((req) => toItem(req, null) !== null)
                                  .length,
                              truncated: listed.truncated,
                          },
                )
                .catch((): null => null),
            timeout,
        ]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Number of pending requests the Requests page would list, or null when Seerr is
 * not configured, unreachable or too slow. Cached for about a minute (failures
 * 15 s); concurrent callers share one Seerr call.
 */
export function getPendingRequestCount(): Promise<PendingRequestCount | null> {
    if (countCache && Date.now() - countCache.at < countCache.ttl) {
        return Promise.resolve(countCache.value);
    }
    if (countInflight) return countInflight;

    const generation = countGeneration;
    const inflight = readPendingCount()
        .then((value) => {
            if (generation === countGeneration) {
                countCache = {
                    at: Date.now(),
                    ttl: value === null ? COUNT_FAILURE_TTL_MS : COUNT_TTL_MS,
                    value,
                };
            }
            return value;
        })
        .finally(() => {
            if (countInflight === inflight) countInflight = null;
        });
    countInflight = inflight;
    return inflight;
}

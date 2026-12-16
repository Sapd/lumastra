// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Admin view of the Seerr requests waiting for a decision (and the ones Seerr
 * marks as failed), approve with options, decline and retry.
 * Seerr stays the source of truth: nothing is stored here, and the API key
 * never leaves the server.
 */

import {
    jellyseerrClient,
    RequestStatus,
    type JellyseerrRequest,
    type JellyseerrSearchResult,
    type RequestDecisionResult,
    type RequestOptionsUpdate,
    type SeerrServiceDetails,
} from '$lib/server/jellyseerr.js';
import { Logger } from '$lib/server/utils/logger.js';
import { getDb } from '$lib/server/database/connection.js';
import {
    getLanguageWishes,
    getWantedLanguages,
    wishMapKey,
    type LanguageWish,
    type LanguageWishKey,
} from '$lib/server/services/arr-language-wish.service.js';
import {
    getOfferedProfileLanguages,
    suggestProfile,
    type OfferedProfileLanguage,
} from '$lib/server/services/arr-profile-language.service.js';
import {
    MAX_WANTED_AUDIO,
    MAX_WANTED_SUBTITLES,
    normalizeWantedLanguages,
} from '$lib/shared/wanted-languages.js';
import type {
    ArrApproveOptions,
    ArrPendingRequest,
    ArrRequestOptions,
} from '$lib/schemas/admin-arr-requests.js';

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
    originalLanguages.clear();
    originalInflight.clear();
}

export type PendingRequestsOutcome =
    | {
          ok: true;
          items: ArrPendingRequest[];
          truncatedPending: boolean;
          truncatedFailed: boolean;
          failedUnavailable: boolean;
          titlesIncomplete: boolean;
      }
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
    const title = nonEmpty(details?.title) ?? nonEmpty(details?.name) ?? embedded.title ?? null;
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
        status: req.status === RequestStatus.FAILED ? 'failed' : 'pending',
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

/** The wishes of all listed titles in one query; null when they cannot be read. */
async function readWishes(
    requests: JellyseerrRequest[],
): Promise<Map<string, LanguageWish> | null> {
    const keys: LanguageWishKey[] = [];
    for (const req of requests) {
        const mediaType = req ? mediaKindOf(req) : null;
        const tmdbId = positiveInt(req?.media?.tmdbId);
        if (mediaType && tmdbId !== null) keys.push({ mediaType, tmdbId });
    }
    const unique = [...new Map(keys.map((k) => [wishMapKey(k), k])).values()];
    const sql = getDb();
    if (!sql || unique.length === 0) return null;
    try {
        return await getLanguageWishes(sql, unique);
    } catch (error) {
        logger.warn('Language wishes could not be read', {
            error: error instanceof Error ? error.name : String(error),
        });
        return null;
    }
}

/**
 * What a row shows for the title. A wish counts as custom only when it names an audio or a
 * subtitle language; otherwise the lists are the server default (information only). `source`
 * says who set a custom wish: an admin, this very request (the stored Seerr request id is
 * this row's), or some other request.
 */
function languageOf(
    wish: LanguageWish | undefined,
    requestId: number,
): NonNullable<ArrPendingRequest['language']> {
    if (wish && (wish.audio.length > 0 || wish.subtitles.length > 0)) {
        return {
            custom: true,
            audio: normalizeWantedLanguages(wish.audio, {
                allowOriginal: true,
                max: MAX_WANTED_AUDIO,
            }),
            subtitles: normalizeWantedLanguages(wish.subtitles, {
                allowOriginal: false,
                max: MAX_WANTED_SUBTITLES,
            }),
            source:
                wish.adminSet === true
                    ? 'admin'
                    : wish.requestId === requestId
                      ? 'requester'
                      : 'other',
        };
    }
    const defaults = getWantedLanguages();
    return {
        custom: false,
        audio: normalizeWantedLanguages(defaults.audio, {
            allowOriginal: true,
            max: MAX_WANTED_AUDIO,
        }),
        subtitles: normalizeWantedLanguages(defaults.subtitles, {
            allowOriginal: false,
            max: MAX_WANTED_SUBTITLES,
        }),
    };
}

export async function listPendingRequests(): Promise<PendingRequestsOutcome> {
    const [pending, failed] = await Promise.all([
        jellyseerrClient.getPendingRequestsForReview(),
        jellyseerrClient.getFailedRequestsForReview(),
    ]);
    if (pending === null) return { ok: false, reason: 'unavailable' };
    // The failed list is a second section: when only it cannot be read the pending
    // list is still worth showing, with a notice (failedUnavailable).
    const requests = [...pending.requests, ...(failed?.requests ?? [])];
    const listed = { requests };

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

    const wishes = await readWishes(listed.requests);

    const items: ArrPendingRequest[] = [];
    listed.requests.forEach((req, index) => {
        try {
            const item = toItem(req, details.get(index) ?? null);
            if (!item) {
                logger.warn('Skipped a pending request Seerr listed without a usable id or type');
                return;
            }
            const tmdbId = positiveInt(req.media?.tmdbId);
            if (wishes && tmdbId !== null) {
                item.language = languageOf(
                    wishes.get(wishMapKey({ mediaType: item.mediaType, tmdbId })),
                    item.id,
                );
            }
            items.push(item);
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
        truncatedPending: pending.truncated,
        truncatedFailed: failed?.truncated ?? false,
        failedUnavailable: failed === null,
        titlesIncomplete: items.some((item) => item.title === null),
    };
}

export async function decideRequest(
    requestId: number,
    decision: 'approve' | 'decline' | 'retry',
): Promise<RequestDecisionResult> {
    const result =
        decision === 'retry'
            ? await jellyseerrClient.retryRequest(requestId)
            : decision === 'approve'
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

// ---------------------------------------------------------------------------
// Approve with options
// ---------------------------------------------------------------------------

export type OptionsOutcome =
    | {
          ok: true;
          options: ArrRequestOptions;
          details: Map<number, SeerrServiceDetails>;
          /** Fields of the request this page never edits, kept when it is updated. */
          held: { languageProfileId?: number | null; tags?: number[] | null };
      }
    | { ok: false; reason: 'not_found' | 'not_pending' | 'unsupported' | 'unavailable' };

type OptionField = 'seasons' | 'serverId' | 'profileId' | 'rootFolder';

/** `applied`: the options written to the request (null for a plain approve). */
export type ApproveOutcome = (
    | RequestDecisionResult
    | { success: false; reason: 'invalid_option'; field: OptionField; optionsApplied?: true }
    | { success: false; reason: 'unsupported'; optionsApplied?: undefined }
) & { applied?: ArrApproveOptions | null };

function sameNumbers(a: number[], b: number[]): boolean {
    const left = [...new Set(a)].sort((x, y) => x - y);
    const right = [...new Set(b)].sort((x, y) => x - y);
    return left.length === right.length && left.every((n, i) => n === right[i]);
}

function isId(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * First audio language of the title's STORED wish (`original` kept as is). The server
 * default never drives a preselect. A read failure is logged and gives null.
 */
async function readWishLanguage(type: MediaKind, tmdbId: number | null): Promise<string | null> {
    const sql = getDb();
    if (!sql || tmdbId === null) return null;
    try {
        const key = { mediaType: type, tmdbId };
        const wish = (await getLanguageWishes(sql, [key])).get(wishMapKey(key));
        return (
            normalizeWantedLanguages(wish?.audio ?? [], { allowOriginal: true, max: 1 })[0] ?? null
        );
    } catch (error) {
        logger.warn('Language wish could not be read', {
            error: error instanceof Error ? error.name : String(error),
        });
        return null;
    }
}

const ORIGINAL_LANGUAGE_TTL_MS = 10 * 60_000;
/** A failed read is retried soon, so a Seerr hiccup does not stick to a title. */
const ORIGINAL_LANGUAGE_FAILED_TTL_MS = 60_000;
const ORIGINAL_LANGUAGE_MAX = 500;
const originalLanguages = new Map<string, { at: number; ttl: number; value: string | null }>();
const originalInflight = new Map<string, Promise<string | null>>();

/** The title's original language through Seerr, cached; null when unknown or unreadable. */
function readOriginalLanguage(type: MediaKind, tmdbId: number): Promise<string | null> {
    const key = `${type}:${tmdbId}`;
    const hit = originalLanguages.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return Promise.resolve(hit.value);
    const running = originalInflight.get(key);
    if (running) return running;
    const promise = jellyseerrClient
        .getOriginalLanguage(type, tmdbId)
        .catch(() => undefined)
        .then((value) => {
            originalLanguages.delete(key);
            if (originalLanguages.size >= ORIGINAL_LANGUAGE_MAX) {
                // Oldest first: a Map keeps insertion order.
                const oldest = originalLanguages.keys().next().value;
                if (oldest !== undefined) originalLanguages.delete(oldest);
            }
            originalLanguages.set(key, {
                at: Date.now(),
                ttl:
                    value === undefined
                        ? ORIGINAL_LANGUAGE_FAILED_TTL_MS
                        : ORIGINAL_LANGUAGE_TTL_MS,
                value: value ?? null,
            });
            return value ?? null;
        })
        .finally(() => originalInflight.delete(key));
    originalInflight.set(key, promise);
    return promise;
}

interface ServerNote {
    languages: Map<number, OfferedProfileLanguage> | null;
    suggestedProfileId: number | null;
    noMatch: boolean;
}

/** Language annotations per offered server; null (no annotation at all) on any failure. */
async function annotateServers(args: {
    kind: 'radarr' | 'sonarr';
    type: MediaKind;
    tmdbId: number | null;
    /** How many servers of this kind Seerr lists, 4K ones included. */
    listedCount: number;
    servers: SeerrServiceDetails[];
    currentServerId: number | null;
    currentProfileId: number | null;
    /** False while some server could not be read: nothing is preselected then. */
    suggest: boolean;
}): Promise<{ wishLanguage: string | null; byServer: Map<number, ServerNote> } | null> {
    try {
        const wishLanguage = await readWishLanguage(args.type, args.tmdbId);
        // Read once, and only when a dual-language profile could cover the wish through it.
        let original: Promise<string | null> | null = null;
        const originalLanguage = () =>
            (original ??=
                args.tmdbId === null
                    ? Promise.resolve(null)
                    : readOriginalLanguage(args.type, args.tmdbId));
        const defaultServer = args.servers.find((d) => d.server.isDefault === true) ?? null;
        const owner = args.currentServerId ?? defaultServer?.server.id ?? null;
        const byServer = new Map<number, ServerNote>();
        await Promise.all(
            args.servers.map(async (d) => {
                const profiles = d.profiles
                    .filter((p) => isId(p?.id))
                    .map((p) => ({ id: p.id, name: nonEmpty(p.name) ?? `#${p.id}` }));
                // Seerr names no address for its servers: a 4K server is annotated only when
                // it is the sole one of its kind, so a 4K and a standard server never mix up.
                const annotatable = d.server.is4k !== true || args.listedCount === 1;
                const languages = annotatable
                    ? await getOfferedProfileLanguages(args.kind, profiles).catch(() => null)
                    : null;
                const defaultProfileId = isId(d.server.activeProfileId)
                    ? d.server.activeProfileId
                    : null;
                const annotated = languages
                    ? profiles.map((p) => ({ id: p.id, ...languages.get(p.id)! }))
                    : [];
                // Only a choice between DL profiles can turn on it.
                const needsOriginal =
                    wishLanguage !== null &&
                    wishLanguage !== 'original' &&
                    wishLanguage !== 'any' &&
                    annotated.filter((p) => p.dualLanguage).length > 1;
                const hint =
                    languages && args.suggest
                        ? suggestProfile(
                              annotated,
                              wishLanguage,
                              d.server.id === owner
                                  ? (args.currentProfileId ?? defaultProfileId)
                                  : defaultProfileId,
                              defaultProfileId,
                              needsOriginal ? await originalLanguage() : null,
                          )
                        : { suggestedProfileId: null, noMatch: false };
                byServer.set(d.server.id, {
                    languages,
                    suggestedProfileId: hint.suggestedProfileId,
                    noMatch: hint.noMatch,
                });
            }),
        );
        return { wishLanguage, byServer };
    } catch (error) {
        logger.warn('Profile languages could not be added', {
            error: error instanceof Error ? error.name : String(error),
        });
        return null;
    }
}

/**
 * What Seerr holds for a pending request, and what it offers instead: the
 * Radarr/Sonarr servers of the request's kind (and 4K-ness) with their quality
 * profiles and root folders, and for a series the seasons that can be on it.
 * Everything is read through Seerr, except the language each profile targets, which is
 * read (GET only, cached, best effort) from Radarr/Sonarr for annotation.
 * Seerr's answers are normalised here (bad ids dropped, names defaulted).
 */
export async function loadRequestOptions(
    requestId: number,
    { annotate = true }: { annotate?: boolean } = {},
): Promise<OptionsOutcome> {
    const req = await jellyseerrClient.getRequestForEdit(requestId);
    if (req === null) return { ok: false, reason: 'unavailable' };
    if (req === 'not_found') return { ok: false, reason: 'not_found' };
    if (req.status !== RequestStatus.PENDING_APPROVAL) return { ok: false, reason: 'not_pending' };

    const type = mediaKindOf(req);
    const tmdbId = positiveInt(req.media?.tmdbId);
    // A request this page cannot edit is not "Seerr unreachable".
    if (type === null || (type === 'tv' && tmdbId === null)) {
        return { ok: false, reason: 'unsupported' };
    }
    const is4k = req.is4k === true;
    const currentSeasons = (req.seasons ?? [])
        .map((s) => s?.seasonNumber)
        .filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0);

    const kind = type === 'movie' ? 'radarr' : 'sonarr';
    const listed = await jellyseerrClient.getServiceServers(kind);
    if (listed === null) return { ok: false, reason: 'unavailable' };
    const matching = listed.filter((server) => server?.is4k === is4k && isId(server.id));
    const loaded = await Promise.all(
        matching.map((server) => jellyseerrClient.getServiceDetails(kind, server.id)),
    );
    const details = new Map<number, SeerrServiceDetails>();
    loaded.forEach((d, i) => {
        if (d) details.set(matching[i].id, d);
    });
    const serversIncomplete = details.size < matching.length;

    // CAP-13: language per profile and the profile matching the wish. Best effort: any failure
    // leaves the options unannotated, and an approve never reads any of it.
    const annotation = annotate
        ? await annotateServers({
              kind,
              type,
              tmdbId,
              listedCount: listed.length,
              servers: [...details.values()],
              currentServerId: isId(req.serverId) ? req.serverId : null,
              currentProfileId: isId(req.profileId) ? req.profileId : null,
              suggest: !serversIncomplete,
          })
        : null;

    let seasons: ArrRequestOptions['seasons'] = [];
    if (type === 'tv' && tmdbId !== null) {
        const offered = await jellyseerrClient.getRequestSeasons(tmdbId, { is4k });
        if (offered === null) return { ok: false, reason: 'unavailable' };
        // Seasons Seerr tracks elsewhere (another request, available) cannot be added;
        // the ones already on this request stay selectable.
        seasons = offered
            .filter((s) => currentSeasons.includes(s.seasonNumber) || !s.isPending)
            .map((s) => ({ seasonNumber: s.seasonNumber, name: nonEmpty(s.name) }));
        for (const n of currentSeasons) {
            if (!seasons.some((s) => s.seasonNumber === n))
                seasons.push({ seasonNumber: n, name: null });
        }
        seasons.sort((a, b) => a.seasonNumber - b.seasonNumber);
    }

    return {
        ok: true,
        details,
        held: { languageProfileId: req.languageProfileId, tags: req.tags },
        options: {
            id: requestId,
            mediaType: type,
            is4k,
            current: {
                serverId: isId(req.serverId) ? req.serverId : null,
                profileId: isId(req.profileId) ? req.profileId : null,
                rootFolder: nonEmpty(req.rootFolder),
                seasons: currentSeasons,
            },
            seasons,
            serversIncomplete,
            ...(annotation?.wishLanguage ? { wishLanguage: annotation.wishLanguage } : {}),
            servers: [...details.values()].map((d) => {
                const note = annotation?.byServer.get(d.server.id);
                const profiles = d.profiles
                    .filter((p) => isId(p?.id))
                    .map((p) => {
                        const known = note?.languages?.get(p.id);
                        const language = known?.language ?? null;
                        return {
                            id: p.id,
                            name: nonEmpty(p.name) ?? `#${p.id}`,
                            ...(language !== null ? { language } : {}),
                            ...(known?.dualLanguage ? { dualLanguage: true } : {}),
                        };
                    });
                return {
                    id: d.server.id,
                    name: nonEmpty(d.server.name) ?? `#${d.server.id}`,
                    isDefault: d.server.isDefault === true,
                    defaultProfileId: isId(d.server.activeProfileId)
                        ? d.server.activeProfileId
                        : null,
                    defaultRootFolder: nonEmpty(d.server.activeDirectory),
                    profiles,
                    rootFolders: d.rootFolders
                        .map((f) => nonEmpty(f?.path))
                        .filter((path): path is string => path !== null),
                    ...(note?.suggestedProfileId != null
                        ? { suggestedProfileId: note.suggestedProfileId }
                        : {}),
                    ...(note?.noMatch ? { noProfileForWish: true } : {}),
                };
            }),
        },
    };
}

/**
 * Approve, first applying the options the admin changed. Untouched options (none
 * sent, or all equal to what the request holds, a null value meaning the default
 * server's) are a plain CAP-3 approve. A value Seerr does not offer is refused
 * before Seerr is asked to change anything. `applied` says what was written.
 */
export async function approveRequestWithOptions(
    requestId: number,
    chosen: ArrApproveOptions,
): Promise<ApproveOutcome> {
    const result = await approveWithOptionsUncounted(requestId, chosen);
    // Same as decideRequest: a request that left the pending list must leave the nav badge too.
    if (result.success || result.reason === 'not_pending') invalidatePendingRequestCount();
    return result;
}

async function approveWithOptionsUncounted(
    requestId: number,
    chosen: ArrApproveOptions,
): Promise<ApproveOutcome> {
    // Approving needs only what Seerr offers; the language annotations stay out of this path.
    const loaded = await loadRequestOptions(requestId, { annotate: false });
    if (!loaded.ok) return { success: false, reason: loaded.reason, applied: null };
    const { options, details } = loaded;
    const current = options.current;

    const invalid = (field: OptionField): ApproveOutcome => ({
        success: false,
        reason: 'invalid_option',
        field,
        applied: null,
    });
    const plain = async (): Promise<ApproveOutcome> => ({
        ...(await jellyseerrClient.approveRequest(requestId)),
        applied: null,
    });

    // Seerr falls back to the default server (and its profile and folder) where the request holds none.
    const defaultServer = [...details.values()].find((d) => d.server.isDefault === true) ?? null;
    const baseServerId = current.serverId ?? defaultServer?.server.id ?? null;
    const baseServer = baseServerId === null ? null : (details.get(baseServerId) ?? null);
    const baseProfile = current.profileId ?? nullableId(baseServer?.server.activeProfileId);
    const baseFolder = current.rootFolder ?? nonEmpty(baseServer?.server.activeDirectory);

    const serverId = chosen.serverId ?? baseServerId;
    const serverChanged = serverId !== baseServerId;
    const profileId = chosen.profileId ?? (serverChanged ? null : baseProfile);
    const rootFolder = chosen.rootFolder ?? (serverChanged ? null : baseFolder);

    const seasonsChanged =
        chosen.seasons !== undefined && !sameNumbers(chosen.seasons, current.seasons);
    const wantsPlacement =
        chosen.serverId !== undefined ||
        chosen.profileId !== undefined ||
        chosen.rootFolder !== undefined;
    const placementChanged =
        wantsPlacement &&
        (serverChanged ||
            (chosen.profileId !== undefined && profileId !== baseProfile) ||
            (chosen.rootFolder !== undefined && rootFolder !== baseFolder));

    if (!seasonsChanged && !placementChanged) return plain();

    const update: RequestOptionsUpdate = { mediaType: options.mediaType };
    const applied: ArrApproveOptions = {};

    if (options.mediaType === 'tv') {
        // A request that names no seasons must not be widened silently: the admin picks them.
        const seasons = chosen.seasons ?? current.seasons;
        if (seasons.length === 0) return invalid('seasons');
        const offered = new Set(options.seasons.map((s) => s.seasonNumber));
        if (!seasons.every((n) => offered.has(n))) return invalid('seasons');
        update.seasons = [...new Set(seasons)].sort((a, b) => a - b);
        if (seasonsChanged) applied.seasons = update.seasons;
    } else if (chosen.seasons !== undefined && chosen.seasons.length > 0) {
        // A film has no seasons; refuse before asking Seerr anything.
        return invalid('seasons');
    }

    if (placementChanged) {
        if (serverId === null) return invalid('serverId');
        const server = details.get(serverId);
        if (!server) return invalid('serverId');
        // A profile belongs to one server: after a server change the admin must pick one of its own.
        if (profileId === null) return invalid('profileId');
        if (!server.profiles.some((p) => p.id === profileId)) return invalid('profileId');
        let folder = rootFolder;
        if (chosen.rootFolder !== undefined) {
            if (!server.rootFolders.some((f) => f.path === chosen.rootFolder)) {
                return invalid('rootFolder');
            }
        } else if (serverChanged) {
            // The old folder belongs to the old server.
            folder = nonEmpty(server.server.activeDirectory);
        }
        update.serverId = serverId;
        update.profileId = profileId;
        if (folder !== null) update.rootFolder = folder;
        applied.serverId = serverId;
        applied.profileId = profileId;
        if (folder !== null) applied.rootFolder = folder;
        if (serverChanged) {
            // Tags and the language profile belong to the old server.
            update.tags = [];
            const lang = server.server.activeLanguageProfileId;
            if (options.mediaType === 'tv' && isId(lang)) update.languageProfileId = lang;
        }
    } else {
        // Seerr's update overwrites placement with whatever the body holds: keep what the request has.
        if (current.serverId !== null) update.serverId = current.serverId;
        if (current.profileId !== null) update.profileId = current.profileId;
        if (current.rootFolder !== null) update.rootFolder = current.rootFolder;
    }
    if (!serverChanged) {
        // The same goes for the fields this page never edits.
        const held = loaded.held;
        if (isId(held.languageProfileId)) update.languageProfileId = held.languageProfileId;
        if (Array.isArray(held.tags)) update.tags = held.tags;
    }

    const result = await jellyseerrClient.approveRequestWithOptions(requestId, update);
    return { ...result, applied };
}

function nullableId(value: unknown): number | null {
    return isId(value) ? value : null;
}

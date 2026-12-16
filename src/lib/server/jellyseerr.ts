// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { readSetting, type SettingSource } from '$lib/server/utils/live-setting.js';
import { config } from './config.js';
import { fetchWithTimeout, TIMEOUTS } from './utils/fetch-utils.js';
import { isSeries } from './utils/media-types';
import { encodePathSegment } from './utils/upstream-path.js';
import { Logger } from './utils/logger';

const logger = Logger.for('Seerr');

const getErrorCode = (value: unknown): string | undefined => {
    if (!value || typeof value !== 'object') return undefined;

    const obj = value as Record<string, unknown>;
    if ('code' in obj && typeof obj.code === 'string') {
        return obj.code;
    }
    return undefined;
};

interface JellyseerrSearchResult {
    id: number; // This IS the TMDB ID
    title?: string; // For movies
    name?: string; // For TV shows
    originalTitle?: string;
    originalName?: string;
    overview?: string;
    releaseDate?: string;
    firstAirDate?: string;
    posterPath?: string;
    backdropPath?: string;
    mediaType: 'movie' | 'tv' | 'person';
    /** Legacy top-level status; Seerr search nests it in `mediaInfo.status`. */
    status?: number;
    /** Present when Seerr knows the title (search and detail lookups). MediaStatus: 1=UNKNOWN, 2=PENDING, 3=PROCESSING, 4=PARTIALLY_AVAILABLE, 5=AVAILABLE, 6=BLOCKLISTED, 7=DELETED */
    mediaInfo?: { status?: number };
    tvdbId?: number; // TVDB ID for TV shows (at root level)
    externalIds?: {
        // External IDs object (nested structure)
        tvdbId?: number;
        imdbId?: string;
    };
    genre_ids?: number[];
}

// TV show details with season request info
interface JellyseerrTvDetails {
    seasons?: Array<{
        seasonNumber: number;
        name: string;
        episodeCount: number;
        airDate?: string;
        overview?: string;
        posterPath?: string;
    }>;
    id: number;
    name: string;
    mediaInfo?: {
        id: number;
        status: number;
        requests?: Array<{
            id: number;
            status: number;
            is4k?: boolean;
            seasons: Array<{
                id: number;
                seasonNumber: number;
                status: number;
            }>;
        }>;
        seasons?: Array<{
            id: number;
            seasonNumber: number;
            status: number;
            status4k?: number;
        }>;
    };
}

export interface SeasonRequestStatus {
    seasonNumber: number;
    isRequested: boolean;
    isAvailable: boolean;
    requestStatus?: 'pending' | 'approved' | 'declined' | 'processing';
    status?: number; // Jellyseerr API status code (1-5)
}

interface JellyseerrSearchResponse {
    page: number;
    totalPages: number;
    totalResults: number;
    results: JellyseerrSearchResult[];
}

// Request status enum matching Jellyseerr
export enum RequestStatus {
    PENDING_APPROVAL = 1,
    APPROVED = 2,
    DECLINED = 3,
    /** Seerr's MediaRequestStatus.FAILED: approved, but Sonarr/Radarr did not take it. */
    FAILED = 4,
    COMPLETED = 5,
}

// Media status enum matching Jellyseerr
export enum MediaStatus {
    UNKNOWN = 1,
    PENDING = 2,
    PROCESSING = 3,
    PARTIALLY_AVAILABLE = 4,
    AVAILABLE = 5,
    BLOCKLISTED = 6,
    DELETED = 7,
}

export interface JellyseerrRequest {
    seasons?: Array<{ seasonNumber: number }>;
    id: number;
    status: RequestStatus | number; // RequestStatus enum or 5 for completed
    /** Radarr/Sonarr server, quality profile and root folder this request will use. */
    serverId?: number | null;
    profileId?: number | null;
    rootFolder?: string | null;
    languageProfileId?: number | null;
    tags?: number[] | null;
    createdAt: string;
    updatedAt: string;
    type: 'movie' | 'tv';
    is4k: boolean;
    media: {
        id: number;
        tmdbId: number;
        tvdbId?: number;
        status: MediaStatus;
        status4k?: MediaStatus;
        createdAt: string;
        updatedAt: string;
        mediaType: 'movie' | 'tv';
        // Additional media info fields
        externalServiceId?: number;
        externalServiceSlug?: string;
        ratingKey?: string;
        jellyfinMediaId?: string;
        jellyfinMediaId4k?: string;
    };
    requestedBy: {
        id: number;
        email: string;
        username?: string;
        displayName: string;
        jellyfinUserId?: string;
    };
    modifiedBy?: {
        id: number;
        displayName: string;
    };
    // Populated media details (when available)
    mediaInfo?: {
        title?: string;
        name?: string;
        posterPath?: string;
        backdropPath?: string;
        overview?: string;
        releaseDate?: string;
        firstAirDate?: string;
    };
}

interface JellyseerrPageInfo {
    pages: number;
    pageSize: number;
    results: number;
    page: number;
}

interface JellyseerrRequestsResponse {
    pageInfo: JellyseerrPageInfo;
    results: JellyseerrRequest[];
}

export interface JellyseerrUser {
    id: number;
    email: string;
    username?: string;
    displayName: string;
    jellyfinUserId?: string;
    jellyfinUsername?: string;
    /** Seerr permission bits (ADMIN 2, MANAGE_REQUESTS 16, AUTO_APPROVE 128, …). */
    permissions?: number;
}

/**
 * Seerr permission bits that run Seerr itself (ADMIN 2, MANAGE_REQUESTS 16). A name-only
 * match never acts as such an account for a non-admin Lumastra caller. Auto-approve alone
 * is a normal per-user setting (a family member) and stays allowed.
 */
const PRIVILEGED_SEERR_PERMISSIONS = 2 | 16;

/** How a Lumastra user is matched to the Seerr account Lumastra acts as. */
export interface ActingMatchOptions {
    /** The Lumastra caller is an admin: a name-only match to a privileged account is allowed. */
    callerIsAdmin: boolean;
}

/**
 * The Seerr account for a Lumastra username, or null.
 *  - The Jellyfin link (`jellyfinUsername`, not editable by the user) first: one match wins,
 *    several are ambiguous (null).
 *  - Else Seerr's username or display name, which its users can edit.
 *    For reads: the first match, as before.
 *    For acting as the user (`acting`): only a single match, and never a Seerr admin or
 *    request manager unless the Lumastra caller is an admin, so a look-alike name cannot
 *    borrow the owner's account.
 */
export function matchSeerrUser(
    users: readonly JellyseerrUser[],
    username: string,
    acting?: ActingMatchOptions,
): JellyseerrUser | null {
    const target = username.toLowerCase();
    const strong = users.filter((u) => u.jellyfinUsername?.toLowerCase() === target);
    if (strong.length === 1) return strong[0];
    if (strong.length > 1) return acting ? null : strong[0];
    const weak = users.filter(
        (u) => u.username?.toLowerCase() === target || u.displayName?.toLowerCase() === target,
    );
    if (!acting) return weak[0] ?? null;
    if (weak.length !== 1) return null;
    const privileged = ((weak[0].permissions ?? 0) & PRIVILEGED_SEERR_PERMISSIONS) !== 0;
    return privileged && !acting.callerIsAdmin ? null : weak[0];
}

/** Seerr reads at most this many user pages (100 each). */
const USER_PAGES_MAX = 50;

export interface JellyseerrQuota {
    movie: {
        days: number;
        limit: number;
        used: number;
        remaining: number;
        restricted: boolean;
    };
    tv: {
        days: number;
        limit: number;
        used: number;
        remaining: number;
        restricted: boolean;
    };
}

/** Outcome of approving or declining a request in Seerr. */
export type RequestDecisionResult =
    | { success: true }
    | {
          success: false;
          reason:
              | 'not_found'
              | 'not_pending'
              | 'not_failed'
              | 'unauthorized'
              | 'refused'
              | 'unavailable'
              | 'failed';
          /** The options were saved on the request, but the approve that followed failed. */
          optionsApplied?: true;
      }
    | {
          success: false;
          reason: 'invalid_option';
          field: 'seasons';
          /** Seerr kept only some of the chosen seasons and saved that; nothing was approved. */
          optionsApplied?: true;
      };

/** What an admin may change on a pending request before approving it. */
export interface RequestOptionsUpdate {
    mediaType: 'movie' | 'tv';
    /** Series only; replaces the seasons of the request. */
    seasons?: number[];
    serverId?: number;
    profileId?: number;
    rootFolder?: string;
    languageProfileId?: number;
    tags?: number[];
}

/** One Radarr/Sonarr server as Seerr offers it (`GET /service/{radarr|sonarr}`). */
export interface SeerrServiceServer {
    id: number;
    name: string;
    is4k: boolean;
    isDefault: boolean;
    activeProfileId?: number;
    activeDirectory?: string;
    activeLanguageProfileId?: number;
}

/** Profiles and root folders of one server (`GET /service/{radarr|sonarr}/{id}`). */
export interface SeerrServiceDetails {
    server: SeerrServiceServer;
    profiles: Array<{ id: number; name: string }>;
    rootFolders: Array<{ path: string }>;
}

/** A non-2xx answer from Seerr. The message stays generic (status only). */
export class SeerrHttpError extends Error {
    constructor(
        readonly status: number,
        statusText: string,
    ) {
        super(`Jellyseerr API error: ${status} ${statusText}`);
        this.name = 'SeerrHttpError';
    }
}

/**
 * Seerr's answer when every asked-for season is already tracked:
 * `202 { message: 'No seasons available to request' }`, with no request id.
 */
const NO_SEASONS_LEFT = /no seasons available/i;

/** `nothingToRequest`: Seerr accepted the call but had nothing left to request. */
export interface CreateRequestResult {
    success: boolean;
    requestId?: number;
    nothingToRequest?: boolean;
    /** Seerr refused (403): this user may not request this. */
    forbidden?: boolean;
    error?: string;
}

export interface JellyseerrCreateRequestResponse {
    id: number;
    status: RequestStatus;
    type: 'movie' | 'tv';
    media: {
        id: number;
        tmdbId: number;
        status: MediaStatus;
        mediaType: 'movie' | 'tv';
    };
    requestedBy: {
        id: number;
        displayName: string;
    };
}

/** How long a successful `/user` listing is reused. A new Seerr account or link shows up within this. */
const USERS_CACHE_TTL_MS = 60_000;

/** How long a DNS failure short-circuits requests before the next one asks Seerr again. */
const UNREACHABLE_RETRY_MS = 60_000;

class JellyseerrClient {
    private readonly baseUrlSource: SettingSource;
    private readonly apiKeySource: SettingSource;
    private failedFor: string | null = null;
    private failedAt = 0;

    /**
     * `/user?take=100` backs every username → Jellyseerr-user lookup, and the
     * home page alone makes three of them per load (request badge twice, the
     * fulfilled-requests row once) — each a full upstream round-trip. Only a
     * successful response is cached; a failure is never remembered, so the
     * next call retries. Keyed by connection so a settings change bypasses it.
     */
    private usersCache: { key: string; at: number; users: JellyseerrUser[] } | null = null;
    private usersInFlight: { key: string; promise: Promise<JellyseerrUser[]> } | null = null;

    /** URL/key are read on every use, so a saved connection applies live. */
    constructor(baseUrl: SettingSource, apiKey: SettingSource) {
        this.baseUrlSource = baseUrl;
        this.apiKeySource = apiKey;
    }

    private get baseUrl(): string {
        return readSetting(this.baseUrlSource).replace(/\/$/, '');
    }

    private get apiKey(): string {
        return readSetting(this.apiKeySource);
    }

    private get configured(): boolean {
        return !!(this.baseUrl && this.apiKey);
    }

    /**
     * The "server not reachable" latch belongs to the URL and key it was
     * raised for — fixing either in settings clears it without a restart.
     *
     * It also lapses after UNREACHABLE_RETRY_MS. It used to hold until a
     * restart: one DNS blip made every later request answer "not reachable"
     * without asking Seerr again, and because the latch is per process, prod's
     * two web replicas disagreed — the tvOS app, pinned to one replica, got
     * `503` from `/api/v1/requests` all day while the other replica served
     * it fine.
     */
    private get connectionFailed(): boolean {
        return (
            this.failedFor !== null &&
            this.failedFor === `${this.baseUrl}|${this.apiKey}` &&
            Date.now() - this.failedAt < UNREACHABLE_RETRY_MS
        );
    }

    private set connectionFailed(failed: boolean) {
        this.failedFor = failed ? `${this.baseUrl}|${this.apiKey}` : null;
        this.failedAt = failed ? Date.now() : 0;
    }

    isConfigured(): boolean {
        return this.configured && !this.connectionFailed;
    }

    private async makeRequest<T>(
        endpoint: string,
        options?: { method?: string; body?: unknown; actAsUser?: number },
    ): Promise<T> {
        if (!this.configured) {
            throw new Error('Jellyseerr not configured');
        }

        const url = `${this.baseUrl}/api/v1${endpoint}`;

        const response = await fetchWithTimeout(
            url,
            {
                method: options?.method || 'GET',
                headers: {
                    'X-Api-Key': this.apiKey,
                    'Content-Type': 'application/json',
                    // Seerr then acts as this user: their permissions and quota apply.
                    ...(options?.actAsUser !== undefined
                        ? { 'X-API-User': String(options.actAsUser) }
                        : {}),
                },
                body: options?.body ? JSON.stringify(options.body) : undefined,
            },
            TIMEOUTS.DEFAULT,
        );
        // Any answer at all means the host resolves again: end the outage so
        // the next one is reported.
        if (this.failedFor !== null) this.connectionFailed = false;

        if (!response.ok) {
            // Capture the upstream body for server-side diagnostics only — it can
            // contain internal infra detail and must never reach the client. The
            // thrown message stays generic (status + statusText); callers that
            // surface errors to users map this to a user-facing string.
            const errorBody = await response.text().catch(() => '');
            logger.warn('Seerr API non-OK response', {
                endpoint,
                status: response.status,
                statusText: response.statusText,
                body: errorBody.slice(0, 500),
            });
            throw new SeerrHttpError(response.status, response.statusText);
        }

        const data: unknown = await response.json();
        return data as T;
    }

    private handleError(context: string, error: unknown): void {
        const err = error instanceof Error ? error : new Error(String(error));
        if (getErrorCode(err.cause) === 'ENOTFOUND') {
            // Warn once per outage, not once per lapsed retry window.
            const alreadyReported = this.failedFor === `${this.baseUrl}|${this.apiKey}`;
            this.connectionFailed = true;
            if (!alreadyReported) {
                logger.warn('Server not reachable', { url: this.baseUrl });
            }
        } else if (!err.message.includes('not configured')) {
            logger.warn(context, { message: err.message });
        }
    }

    async search(query: string, limit: number = 20): Promise<JellyseerrSearchResult[]> {
        if (!this.isConfigured()) return [];
        try {
            const encodedQuery = encodeURIComponent(query);
            const response = await this.makeRequest<JellyseerrSearchResponse>(
                `/search?query=${encodedQuery}&page=1`,
            );

            return response.results.slice(0, limit);
        } catch (error) {
            this.handleError('search', error);
            return [];
        }
    }

    /**
     * Get all users from Jellyseerr
     */
    async getUsers(): Promise<JellyseerrUser[]> {
        if (!this.isConfigured()) return [];
        const key = `${this.baseUrl}|${this.apiKey}`;
        if (this.usersCache?.key === key && Date.now() - this.usersCache.at < USERS_CACHE_TTL_MS) {
            return this.usersCache.users;
        }
        if (this.usersInFlight?.key === key) return this.usersInFlight.promise;

        const promise = (async () => {
            try {
                // Every page: a user past the first 100 must still be found.
                const users: JellyseerrUser[] = [];
                for (let page = 0; page < USER_PAGES_MAX; page++) {
                    const response = await this.makeRequest<{
                        pageInfo: JellyseerrPageInfo;
                        results: JellyseerrUser[];
                    }>(`/user?take=100&skip=${page * 100}`);
                    const results = response.results || [];
                    users.push(...results);
                    if (results.length < 100) break;
                }
                this.usersCache = { key, at: Date.now(), users };
                return users;
            } catch (error) {
                this.handleError('getUsers', error);
                return [];
            } finally {
                if (this.usersInFlight?.key === key) this.usersInFlight = null;
            }
        })();
        this.usersInFlight = { key, promise };
        return promise;
    }

    /**
     * Find Jellyseerr user by Lumastra username
     */
    async getUserByUsername(username: string): Promise<JellyseerrUser | null> {
        if (!this.isConfigured()) return null;
        try {
            const users = await this.getUsers();
            const target = username.toLowerCase();
            // Prefer the stable, unique linkage field: jellyfinUsername. This is
            // the field set when a Jellyseerr account is bound to a Jellyfin
            // user, so it uniquely identifies the account and avoids the
            // collision risk of matching on the human-editable displayName.
            let user = users.find((u) => u.jellyfinUsername?.toLowerCase() === target);
            // Resilience fallback: some deployments don't populate
            // jellyfinUsername (e.g. local Jellyseerr accounts). Fall back to
            // username/displayName, but log when this resolves so an operator
            // can spot a potential collision.
            if (!user) {
                user = users.find(
                    (u) =>
                        u.username?.toLowerCase() === target ||
                        u.displayName?.toLowerCase() === target,
                );
                if (user) {
                    logger.debug(
                        'Jellyseerr user matched via non-canonical field (username/displayName) — collision risk if names are not unique',
                        {
                            event: 'jellyseerr_user_fuzzy_match',
                            attempted_username: username,
                            matched_user_id: user.id,
                        },
                    );
                }
            }
            if (!user) {
                logger.info(
                    'Jellyseerr user lookup returned no match — per-user features will no-op for this user',
                    {
                        event: 'jellyseerr_user_not_found',
                        attempted_username: username,
                    },
                );
            }
            return user || null;
        } catch (error) {
            this.handleError('getUserByUsername', error);
            return null;
        }
    }

    /**
     * Resolve a username to a Jellyseerr user, distinguishing the three states
     * a caller needs to react to differently:
     *
     *  - `linked`        — user found; `user` is populated.
     *  - `not_linked`    — service is reachable but this username has no
     *                      matching Jellyseerr account (a benign, expected
     *                      state — surface as a non-error "not linked" hint).
     *  - `unavailable`   — Jellyseerr isn't configured or the lookup failed
     *                      (fail-soft for genuine upstream errors).
     *
     * This lets the pending/quota endpoints return a distinct, non-leaky signal
     * for "no Jellyseerr link" instead of an ambiguous empty 200.
     */
    async resolveUserLink(
        username: string,
        acting?: ActingMatchOptions,
    ): Promise<
        | { state: 'linked'; user: JellyseerrUser }
        | { state: 'not_linked' }
        | { state: 'unavailable' }
    > {
        if (!this.isConfigured()) return { state: 'unavailable' };
        try {
            const users = await this.getUsers();
            const user = matchSeerrUser(users, username, acting);
            if (user) return { state: 'linked', user };
            return { state: 'not_linked' };
        } catch (error) {
            this.handleError('resolveUserLink', error);
            return { state: 'unavailable' };
        }
    }

    /**
     * Get all requests, optionally filtered by user
     */
    async getRequests(
        options: {
            requestedBy?: number; // Jellyseerr user ID
            status?: 'approved' | 'pending' | 'declined' | 'all';
            take?: number;
            skip?: number;
        } = {},
    ): Promise<JellyseerrRequest[]> {
        if (!this.isConfigured()) return [];
        try {
            const params = new URLSearchParams();
            params.set('take', String(options.take || 50));
            if (options.skip) params.set('skip', String(options.skip));
            if (options.requestedBy) params.set('requestedBy', String(options.requestedBy));
            if (options.status && options.status !== 'all') {
                // Map status string to filter parameter
                params.set('filter', options.status);
            }

            const response = await this.makeRequest<JellyseerrRequestsResponse>(
                `/request?${params.toString()}`,
            );
            return response.results || [];
        } catch (error) {
            this.handleError('getRequests', error);
            return [];
        }
    }

    /**
     * Get requests for a user that are now available or partially available.
     * Returns requests where the media status is AVAILABLE (5) or PARTIALLY_AVAILABLE (4).
     */
    async getFulfilledRequestsForUser(username: string): Promise<JellyseerrRequest[]> {
        if (!this.isConfigured()) return [];
        try {
            const user = await this.getUserByUsername(username);
            if (!user) {
                // This is expected when user doesn't exist in Jellyseerr - not an error
                return [];
            }

            // Get all requests for this user
            const allRequests = await this.getRequests({
                requestedBy: user.id,
                status: 'approved',
                take: 100,
            });

            // Filter to requests where media is now available or partially available
            // PARTIALLY_AVAILABLE (4) = at least some episodes are ready
            // AVAILABLE (5) = all content is ready
            // For 4K requests, check status4k instead of status
            const fulfilledRequests = allRequests.filter((req) => {
                const relevantStatus = req.is4k ? req.media.status4k : req.media.status;
                return (
                    relevantStatus === MediaStatus.AVAILABLE ||
                    relevantStatus === MediaStatus.PARTIALLY_AVAILABLE
                );
            });

            return fulfilledRequests;
        } catch (error) {
            this.handleError('getFulfilledRequestsForUser', error);
            return [];
        }
    }

    /**
     * Get media details for a TMDB ID (movie or TV)
     */
    async getMediaByTmdbId(
        tmdbId: number,
        mediaType: 'movie' | 'tv',
    ): Promise<JellyseerrSearchResult | null> {
        if (!this.isConfigured()) return null;
        try {
            const response = await this.makeRequest<JellyseerrSearchResult>(
                `/${mediaType}/${tmdbId}`,
            );
            return response;
        } catch (error) {
            this.handleError(`getMediaByTmdbId ${mediaType}/${tmdbId}`, error);
            return null;
        }
    }

    /**
     * Get user's request quota (how many requests they can make)
     */
    async getUserQuota(userId: number): Promise<JellyseerrQuota | null> {
        if (!this.isConfigured()) return null;
        try {
            // Seerr leaves `limit` and `days` out for a user without a quota of its own.
            // A missing limit means 0 (unlimited), as Seerr treats it.
            // Anything that is not a non-negative number counts as missing.
            type RawQuota = {
                days?: unknown;
                limit?: unknown;
                used?: unknown;
                restricted?: unknown;
            };
            const response = await this.makeRequest<{ movie?: RawQuota; tv?: RawQuota } | null>(
                `/user/${userId}/quota`,
            );
            const count = (value: unknown): number =>
                typeof value === 'number' && Number.isFinite(value) && value > 0
                    ? Math.floor(value)
                    : 0;
            const normalise = (raw: RawQuota | undefined): JellyseerrQuota['movie'] => {
                const limit = count(raw?.limit);
                const used = count(raw?.used);
                return {
                    days: count(raw?.days),
                    limit,
                    used,
                    restricted: raw?.restricted === true,
                    remaining: limit === 0 ? Infinity : Math.max(0, limit - used),
                };
            };
            return { movie: normalise(response?.movie), tv: normalise(response?.tv) };
        } catch (error) {
            this.handleError(`getUserQuota ${userId}`, error);
            return null;
        }
    }

    /**
     * Create a media request on behalf of a user
     */
    async createRequest(
        tmdbId: number,
        mediaType: 'movie' | 'tv',
        userId: number,
        seasons?: number[],
    ): Promise<CreateRequestResult> {
        if (!this.isConfigured()) {
            return { success: false, error: 'Jellyseerr not configured' };
        }
        // Seerr reads a non-numeric X-API-User as user 1 (its admin): never send one.
        if (!Number.isSafeInteger(userId) || userId <= 0) {
            logger.warn('Refusing a request for an invalid Seerr user id', { mediaType, tmdbId });
            return { success: false, error: 'User not found in Jellyseerr' };
        }

        try {
            // Sent as the user (X-API-User), not as the API key's admin with a
            // `userId`: Seerr approves a request automatically when the CALLER may
            // auto-approve, so asking as the admin approved every request and
            // skipped the user's quota.
            const body: Record<string, unknown> = {
                mediaType,
                mediaId: tmdbId,
            };

            // For TV shows, include seasons array if specified
            if (isSeries(mediaType) && seasons && seasons.length > 0) {
                body.seasons = seasons;
            }

            const response = await this.makeRequest<
                JellyseerrCreateRequestResponse | { id?: undefined; message?: unknown } | null
            >('/request', {
                method: 'POST',
                body,
                actAsUser: userId,
            });

            if (typeof response?.id !== 'number') {
                const message =
                    response && typeof response.message === 'string' ? response.message : undefined;
                // Only Seerr's "no seasons left" answer means nothing was needed. Any
                // other id-less 2xx (a proxy page, a changed contract) is a failure.
                const nothingToRequest = message !== undefined && NO_SEASONS_LEFT.test(message);
                logger.info('Seerr created no request', {
                    mediaType,
                    tmdbId,
                    seasons,
                    message: message?.slice(0, 200),
                });
                return nothingToRequest
                    ? {
                          success: false,
                          nothingToRequest: true,
                          error: 'Everything asked for is already requested or available',
                      }
                    : { success: false, error: 'Failed to create request' };
            }

            const requestedBy = (response as { requestedBy?: { id?: unknown } }).requestedBy?.id;
            if (typeof requestedBy === 'number' && requestedBy !== userId) {
                logger.error('Seerr filed the request under another user than asked', {
                    requestId: response.id,
                    expected: userId,
                    actual: requestedBy,
                });
            }
            return {
                success: true,
                requestId: response.id,
            };
        } catch (error) {
            // The user's own Seerr rights apply: 403 means this user may not request this
            // (no request permission for the kind or 4K, or the Seerr quota is used up).
            if (error instanceof SeerrHttpError && error.status === 403) {
                logger.info('Seerr refused the request for this user', {
                    mediaType,
                    tmdbId,
                    userId,
                });
                return { success: false, forbidden: true, error: 'Not permitted by Seerr' };
            }
            // Seerr answers 409 (DuplicateMediaRequestError) for a movie, or a
            // whole show, that already has an open request.
            if (error instanceof SeerrHttpError && error.status === 409) {
                logger.info('Seerr reports the request already exists', { mediaType, tmdbId });
                return {
                    success: false,
                    nothingToRequest: true,
                    error: 'Everything asked for is already requested or available',
                };
            }
            // Detail is logged server-side via handleError; never surface the raw
            // upstream message (may contain infra detail) to the caller. Return a
            // generic, user-safe error string instead.
            this.handleError(`createRequest ${mediaType}/${tmdbId}`, error);
            return {
                success: false,
                error: 'Failed to create request',
            };
        }
    }

    /**
     * Get a user's pending/processing requests (not yet available)
     */
    async getUserPendingRequests(userId: number): Promise<JellyseerrRequest[]> {
        if (!this.isConfigured()) return [];
        try {
            // Get all requests for the user
            const allRequests = await this.getRequests({
                requestedBy: userId,
                take: 50,
            });

            // Filter to only pending/processing (not available yet)
            // Request status 5 means completed/available
            // For 4K requests, check status4k instead of status
            return allRequests.filter((req) => {
                // If the request itself is completed (status 5), it's done
                if (req.status === 5) return false;

                // Check the appropriate media status based on 4K or regular
                const relevantStatus = req.is4k ? req.media.status4k : req.media.status;
                return relevantStatus !== MediaStatus.AVAILABLE;
            });
        } catch (error) {
            this.handleError(`getUserPendingRequests ${userId}`, error);
            return [];
        }
    }

    /**
     * Get a user's pending requests by username.
     * Convenience method that combines user lookup and request fetching.
     */
    async getPendingRequestsForUser(username: string): Promise<JellyseerrRequest[]> {
        if (!this.isConfigured()) return [];
        try {
            const user = await this.getUserByUsername(username);
            if (!user) return [];
            return this.getUserPendingRequests(user.id);
        } catch (error) {
            this.handleError('getPendingRequestsForUser', error);
            return [];
        }
    }

    /**
     * Get a single request by Jellyseerr request ID.
     *
     * Returns `null` when:
     *  - Jellyseerr is not configured / reachable.
     *  - The request does not exist (404 from upstream).
     */
    async getRequestById(requestId: number): Promise<JellyseerrRequest | null> {
        if (!this.isConfigured()) return null;
        try {
            const response = await this.makeRequest<JellyseerrRequest>(`/request/${requestId}`);
            return response;
        } catch (error) {
            // 404 from Jellyseerr is a non-error (request simply doesn't exist)
            const err = error instanceof Error ? error : new Error(String(error));
            if (err.message.includes('404')) return null;
            this.handleError(`getRequestById ${requestId}`, error);
            return null;
        }
    }

    /**
     * The newest requests still waiting for a decision, across all users
     * (`GET /request?filter=pending&sort=added`). `truncated` is true when Seerr
     * holds more pending requests than the `take` asked for.
     *
     * Returns `null` when Seerr is not configured or the call failed, so a
     * caller can tell "nothing pending" from "could not ask".
     */
    getPendingRequestsForReview(
        take = 100,
    ): Promise<{ requests: JellyseerrRequest[]; truncated: boolean } | null> {
        return this.getRequestsForReview('pending', take);
    }

    /**
     * Requests Seerr marks as failed (`GET /request?filter=failed`), newest
     * first. Same `null` contract as the pending list.
     */
    getFailedRequestsForReview(
        take = 20,
    ): Promise<{ requests: JellyseerrRequest[]; truncated: boolean } | null> {
        return this.getRequestsForReview('failed', take);
    }

    private async getRequestsForReview(
        filter: 'pending' | 'failed',
        take: number,
    ): Promise<{ requests: JellyseerrRequest[]; truncated: boolean } | null> {
        if (!this.isConfigured()) return null;
        try {
            const params = new URLSearchParams({
                filter,
                sort: 'added',
                take: String(take),
            });
            const response = await this.makeRequest<JellyseerrRequestsResponse>(
                `/request?${params.toString()}`,
            );
            const requests = Array.isArray(response?.results) ? response.results : [];
            const total = response?.pageInfo?.results;
            return {
                requests,
                truncated: typeof total === 'number' ? total > requests.length : false,
            };
        } catch (error) {
            this.handleError(`getRequestsForReview ${filter}`, error);
            return null;
        }
    }

    /** Approve a pending request (`POST /request/{id}/approve`). */
    approveRequest(requestId: number): Promise<RequestDecisionResult> {
        return this.decideRequest(requestId, 'approve');
    }

    /** Decline a pending request without a reason (`POST /request/{id}/decline`). */
    declineRequest(requestId: number): Promise<RequestDecisionResult> {
        return this.decideRequest(requestId, 'decline');
    }

    /**
     * Retry a failed request (`POST /request/{id}/retry`). Seerr moves it back to
     * approved and hands it to Sonarr/Radarr again; it answers 409 for any
     * request that is not failed.
     */
    retryRequest(requestId: number): Promise<RequestDecisionResult> {
        return this.decideRequest(requestId, 'retry');
    }

    /**
     * Change the options of a pending request (`PUT /request/{id}`), then approve
     * it (`POST /request/{id}/approve`). Seerr refuses the PUT for a request that
     * is no longer pending (409), so nothing is approved with stale options.
     * The two calls are not atomic: when the PUT lands and the approve fails, the
     * request stays pending with the new options and the failure carries
     * `optionsApplied: true`. Seerr's PUT drops seasons it cannot take (already
     * available, held by another request); if the saved seasons differ from the
     * ones sent, nothing is approved.
     */
    async approveRequestWithOptions(
        requestId: number,
        update: RequestOptionsUpdate,
    ): Promise<RequestDecisionResult> {
        if (!this.isConfigured()) return { success: false, reason: 'unavailable' };
        let updated: { id?: unknown; seasons?: unknown } | null;
        try {
            updated = await this.makeRequest<{ id?: unknown; seasons?: unknown } | null>(
                `/request/${encodePathSegment(requestId)}`,
                { method: 'PUT', body: update },
            );
        } catch (error) {
            if (error instanceof SeerrHttpError) return this.mapUpdateError(requestId, error);
            // Unknown whether the change landed. It is idempotent: ask the admin to try again.
            this.handleError(`updateRequest ${requestId}`, error);
            return { success: false, reason: 'unavailable' };
        }
        // Seerr answers 202 `{ message: 'No seasons available to request' }` when
        // the chosen seasons leave nothing to request: the request is unchanged.
        if (updated?.id !== requestId) {
            return { success: false, reason: 'invalid_option', field: 'seasons' };
        }
        if (update.seasons && Array.isArray(updated.seasons)) {
            const saved = new Set(
                (updated.seasons as Array<{ seasonNumber?: unknown }>).map((s) => s?.seasonNumber),
            );
            const sent = new Set(update.seasons);
            if (saved.size !== sent.size || [...sent].some((n) => !saved.has(n))) {
                return {
                    success: false,
                    reason: 'invalid_option',
                    field: 'seasons',
                    optionsApplied: true,
                };
            }
        }
        const approved = await this.decideRequest(requestId, 'approve');
        return approved.success ? approved : { ...approved, optionsApplied: true };
    }

    /**
     * Answer of the options PUT. Unlike approve/decline, a 403 here also means a quota
     * or permission refusal ("Series Quota exceeded."), not a bad key, so only 401
     * says the key was refused.
     */
    private async mapUpdateError(
        requestId: number,
        error: SeerrHttpError,
    ): Promise<RequestDecisionResult> {
        if (error.status === 409) return { success: false, reason: 'not_pending' };
        if (error.status === 400) {
            return { success: false, reason: 'invalid_option', field: 'seasons' };
        }
        if (error.status === 404) {
            // Only a re-read proves the request is gone; the 404 may come from the update itself.
            const current = await this.getRequestForEdit(requestId);
            return { success: false, reason: current === 'not_found' ? 'not_found' : 'failed' };
        }
        this.handleError(`updateRequest ${requestId}`, error);
        if (error.status === 401) return { success: false, reason: 'unauthorized' };
        if (error.status === 403) return { success: false, reason: 'refused' };
        return { success: false, reason: 'failed' };
    }

    /** One Radarr or Sonarr server list as Seerr offers it; null when Seerr cannot be asked. */
    async getServiceServers(kind: 'radarr' | 'sonarr'): Promise<SeerrServiceServer[] | null> {
        if (!this.isConfigured()) return null;
        try {
            const list = await this.makeRequest<unknown>(`/service/${encodePathSegment(kind)}`);
            return Array.isArray(list) ? (list as SeerrServiceServer[]) : [];
        } catch (error) {
            this.handleError(`getServiceServers ${kind}`, error);
            return null;
        }
    }

    /** Profiles and root folders of one server; null when Seerr cannot be asked or has no such server. */
    async getServiceDetails(
        kind: 'radarr' | 'sonarr',
        serverId: number,
    ): Promise<SeerrServiceDetails | null> {
        if (!this.isConfigured()) return null;
        try {
            const details = await this.makeRequest<Partial<SeerrServiceDetails> | null>(
                `/service/${encodePathSegment(kind)}/${encodePathSegment(serverId)}`,
            );
            if (!details?.server) return null;
            return {
                server: details.server,
                profiles: Array.isArray(details.profiles) ? details.profiles : [],
                rootFolders: Array.isArray(details.rootFolders) ? details.rootFolders : [],
            };
        } catch (error) {
            this.handleError(`getServiceDetails ${kind}/${serverId}`, error);
            return null;
        }
    }

    /**
     * One request read straight from Seerr, to compare its options and status.
     * `'not_found'` for a 404, `null` when Seerr cannot be asked.
     */
    async getRequestForEdit(requestId: number): Promise<JellyseerrRequest | 'not_found' | null> {
        if (!this.isConfigured()) return null;
        try {
            return await this.makeRequest<JellyseerrRequest>(
                `/request/${encodePathSegment(requestId)}`,
            );
        } catch (error) {
            if (error instanceof SeerrHttpError && error.status === 404) return 'not_found';
            this.handleError(`getRequestForEdit ${requestId}`, error);
            return null;
        }
    }

    private mapDecisionError(
        requestId: number,
        label: string,
        error: SeerrHttpError,
        decision: 'approve' | 'decline' | 'retry',
    ): RequestDecisionResult {
        // 404: no such request. 409: it is not in the state the action needs (decided elsewhere).
        if (error.status === 404) return { success: false, reason: 'not_found' };
        if (error.status === 409) {
            return { success: false, reason: decision === 'retry' ? 'not_failed' : 'not_pending' };
        }
        // The configured API key is refused. Detail stays in the log.
        this.handleError(`${label}Request ${requestId}`, error);
        if (error.status === 401 || error.status === 403) {
            return { success: false, reason: 'unauthorized' };
        }
        return { success: false, reason: 'failed' };
    }

    private async decideRequest(
        requestId: number,
        decision: 'approve' | 'decline' | 'retry',
    ): Promise<RequestDecisionResult> {
        if (!this.isConfigured()) return { success: false, reason: 'unavailable' };
        try {
            await this.makeRequest<unknown>(
                `/request/${encodePathSegment(requestId)}/${decision}`,
                { method: 'POST' },
            );
            return { success: true };
        } catch (error) {
            if (error instanceof SeerrHttpError) {
                return this.mapDecisionError(requestId, decision, error, decision);
            }
            // A timeout, a dropped connection or a 2xx that is not JSON: Seerr may
            // have applied the change anyway. Read the request back before answering.
            return this.confirmDecision(requestId, decision, error);
        }
    }

    private async confirmDecision(
        requestId: number,
        decision: 'approve' | 'decline' | 'retry',
        original: unknown,
    ): Promise<RequestDecisionResult> {
        this.handleError(`${decision}Request ${requestId}`, original);
        try {
            const current = await this.makeRequest<{ status?: number } | null>(
                `/request/${encodePathSegment(requestId)}`,
            );
            // A retried request goes back to approved; one still failed did not go through.
            const done =
                decision === 'decline'
                    ? current?.status === RequestStatus.DECLINED
                    : current?.status === RequestStatus.APPROVED;
            if (done) return { success: true };
            return { success: false, reason: 'unavailable' };
        } catch (error) {
            if (error instanceof SeerrHttpError && error.status === 404) {
                return { success: false, reason: 'not_found' };
            }
            return { success: false, reason: 'unavailable' };
        }
    }

    /**
     * Get user quota by username.
     * Convenience method that combines user lookup and quota fetching.
     */
    async getQuotaForUser(username: string): Promise<JellyseerrQuota | null> {
        if (!this.isConfigured()) return null;
        try {
            const user = await this.getUserByUsername(username);
            if (!user) return null;
            return this.getUserQuota(user.id);
        } catch (error) {
            this.handleError('getQuotaForUser', error);
            return null;
        }
    }

    /**
     * The title's original language as TMDB gives it through Seerr (`en`, `ja`), null when
     * TMDB names none, undefined when Seerr could not be read.
     */
    async getOriginalLanguage(
        type: 'movie' | 'tv',
        tmdbId: number,
    ): Promise<string | null | undefined> {
        if (!this.isConfigured()) return undefined;
        try {
            const details = await this.makeRequest<{ originalLanguage?: unknown } | null>(
                `/${type}/${tmdbId}`,
            );
            const raw = details?.originalLanguage;
            const code = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
            if (!/^[a-z]{2}$/.test(code) || code === 'xx') return null; // xx: TMDB's "no language"
            return code === 'cn' ? 'zh' : code; // cn: TMDB's Cantonese
        } catch (error) {
            this.handleError('getOriginalLanguage', error);
            return undefined;
        }
    }

    /**
     * Get season request status for a TV show
     * Returns info about which seasons are requested/available
     *
     * Season status codes from Jellyseerr:
     * 1 = UNKNOWN (not requested)
     * 2 = PENDING (requested, waiting)
     * 3 = PROCESSING (approved, being downloaded)
     * 4 = PARTIALLY_AVAILABLE (some episodes)
     * 5 = AVAILABLE (fully available)
     */
    async getRequestSeasons(tmdbId: number, opts?: { is4k?: boolean }) {
        if (!this.isConfigured()) return null;
        try {
            const details = await this.makeRequest<JellyseerrTvDetails>(`/tv/${tmdbId}`);
            // Seasons inside an open (pending or approved) request, even while
            // their season status still reads UNKNOWN: Seerr refuses those too.
            const inOpenRequest = new Set<number>();
            for (const request of details.mediaInfo?.requests ?? []) {
                if (
                    request.status !== RequestStatus.PENDING_APPROVAL &&
                    request.status !== RequestStatus.APPROVED
                ) {
                    continue;
                }
                // Seerr keeps 4K and regular seasons apart: a 4K request does not hold a regular season.
                if (opts?.is4k !== undefined && (request.is4k === true) !== opts.is4k) continue;
                for (const season of request.seasons ?? []) inOpenRequest.add(season.seasonNumber);
            }
            return (details.seasons ?? []).map((season) => {
                const tracked = details.mediaInfo?.seasons?.find(
                    (item) => item.seasonNumber === season.seasonNumber,
                );
                const status = opts?.is4k ? tracked?.status4k : tracked?.status;
                const trackedAs = seasonTrackedAs(status, inOpenRequest.has(season.seasonNumber));
                return {
                    seasonNumber: season.seasonNumber,
                    name: season.name,
                    episodeCount: season.episodeCount,
                    airDate: season.airDate ?? null,
                    overview: season.overview ?? null,
                    posterPath: season.posterPath ?? null,
                    isAvailable: status === MediaStatus.AVAILABLE,
                    // Not requestable: POST /request refuses every season Seerr
                    // already tracks, so the picker must not offer or preselect it.
                    isPending: trackedAs !== undefined,
                    ...(trackedAs ? { trackedAs } : {}),
                };
            });
        } catch (error) {
            this.handleError('getRequestSeasons', error);
            return null;
        }
    }

    async getSeasonRequestStatus(tmdbId: number): Promise<SeasonRequestStatus[]> {
        if (!this.isConfigured()) return [];
        try {
            const response = await this.makeRequest<JellyseerrTvDetails>(`/tv/${tmdbId}`);

            const mediaInfo = response.mediaInfo;

            if (!mediaInfo) return [];

            // Build a map of season statuses from mediaInfo.seasons
            const seasonMap = new Map<number, SeasonRequestStatus>();

            // First, process seasons from mediaInfo.seasons (aggregate status)
            if (mediaInfo.seasons) {
                for (const season of mediaInfo.seasons) {
                    const status = season.status;

                    // Determine availability and request status based on season status
                    const isAvailable = status === MediaStatus.AVAILABLE;
                    // PENDING, PROCESSING, PARTIALLY_AVAILABLE or AVAILABLE. Not
                    // BLOCKLISTED (6) or DELETED (7), which sort above them.
                    const isRequested = isRequestedStatus(status);

                    // Map status to request status string
                    let requestStatus:
                        'pending' | 'approved' | 'declined' | 'processing' | undefined;
                    if (status === MediaStatus.PENDING) {
                        requestStatus = 'pending';
                    } else if (status === MediaStatus.PROCESSING) {
                        requestStatus = 'processing';
                    } else if (status === MediaStatus.PARTIALLY_AVAILABLE) {
                        requestStatus = 'processing'; // Still being downloaded
                    } else if (status === MediaStatus.AVAILABLE) {
                        requestStatus = 'approved'; // Completed
                    }

                    seasonMap.set(season.seasonNumber, {
                        seasonNumber: season.seasonNumber,
                        isAvailable,
                        isRequested,
                        requestStatus,
                        status, // Include the numeric status code
                    });
                }
            }

            // Then, check mediaInfo.requests for pending requests that may not yet
            // be reflected in mediaInfo.seasons (race condition fix)
            // This handles the case where a request was JUST created
            if (mediaInfo.requests) {
                for (const request of mediaInfo.requests) {
                    // Request status: 1=PENDING, 2=APPROVED, 3=DECLINED
                    const requestIsPending = request.status === 1;
                    const requestIsApproved = request.status === 2;

                    if (request.seasons) {
                        for (const reqSeason of request.seasons) {
                            const existingStatus = seasonMap.get(reqSeason.seasonNumber);

                            // If the season shows as UNKNOWN (status=1) but we have a pending/approved request,
                            // update it to reflect the actual request state
                            if (!existingStatus || existingStatus.status === MediaStatus.UNKNOWN) {
                                // Request season status can be different from the request status
                                // Season status: 1=UNKNOWN, 2=PENDING, 3=PROCESSING, etc.
                                const seasonStatus = reqSeason.status;

                                // Determine the effective status:
                                // - If the season has a status >= 2, use it
                                // - Otherwise, if the request is pending/approved, treat the season as pending
                                let effectiveStatus = seasonStatus;
                                let isRequested = isRequestedStatus(seasonStatus);
                                let requestStatus:
                                    'pending' | 'approved' | 'declined' | 'processing' | undefined;

                                if (isRequestedStatus(seasonStatus)) {
                                    // Season has a valid status
                                    if (seasonStatus === MediaStatus.PENDING) {
                                        requestStatus = 'pending';
                                    } else if (seasonStatus === MediaStatus.PROCESSING) {
                                        requestStatus = 'processing';
                                    } else if (seasonStatus === MediaStatus.PARTIALLY_AVAILABLE) {
                                        requestStatus = 'processing';
                                    } else if (seasonStatus === MediaStatus.AVAILABLE) {
                                        requestStatus = 'approved';
                                    }
                                } else if (requestIsPending || requestIsApproved) {
                                    // Season shows UNKNOWN but request exists - treat as pending
                                    effectiveStatus = MediaStatus.PENDING;
                                    isRequested = true;
                                    requestStatus = 'pending';
                                }

                                seasonMap.set(reqSeason.seasonNumber, {
                                    seasonNumber: reqSeason.seasonNumber,
                                    isAvailable: effectiveStatus === MediaStatus.AVAILABLE,
                                    isRequested,
                                    requestStatus,
                                    status: effectiveStatus,
                                });
                            }
                        }
                    }
                }
            }

            return Array.from(seasonMap.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
        } catch (error) {
            this.handleError(`getSeasonRequestStatus ${tmdbId}`, error);
            return [];
        }
    }

    /**
     * Create a request by username.
     * Convenience method that combines user lookup and request creation.
     */
    /**
     * Create a request as the Seerr account of `username`, matched with the strict acting
     * rules (`matchSeerrUser`). `seerrUserId`: the account the caller already resolved
     * with those rules, so the quota check and the request use the same account.
     */
    async createRequestForUser(
        tmdbId: number,
        mediaType: 'movie' | 'tv',
        username: string,
        seasons?: number[],
        opts: { seerrUserId?: number; callerIsAdmin?: boolean } = {},
    ): Promise<CreateRequestResult> {
        if (!this.isConfigured()) {
            return { success: false, error: 'Jellyseerr not configured' };
        }

        try {
            let userId = opts.seerrUserId;
            if (userId === undefined) {
                const link = await this.resolveUserLink(username, {
                    callerIsAdmin: opts.callerIsAdmin === true,
                });
                if (link.state !== 'linked') {
                    return { success: false, error: 'User not found in Jellyseerr' };
                }
                userId = link.user.id;
            }
            return this.createRequest(tmdbId, mediaType, userId, seasons);
        } catch (error) {
            // Generic, user-safe error — detail is logged via handleError.
            this.handleError('createRequestForUser', error);
            return { success: false, error: 'Failed to create request' };
        }
    }
}

/** PENDING through AVAILABLE: Seerr has (had) a request for it. */
function isRequestedStatus(status: number | undefined): boolean {
    return status !== undefined && status >= MediaStatus.PENDING && status <= MediaStatus.AVAILABLE;
}

export type SeasonTrackedAs = 'requested' | 'partly_available' | 'blocklisted';

/**
 * Why Seerr would refuse a request for this season, or undefined when it is
 * requestable (unknown, deleted) or already fully available. An allow-list:
 * a status Seerr adds later stays requestable instead of silently locked.
 */
function seasonTrackedAs(
    status: number | undefined,
    inOpenRequest: boolean,
): SeasonTrackedAs | undefined {
    switch (status) {
        case MediaStatus.PENDING:
        case MediaStatus.PROCESSING:
            return 'requested';
        case MediaStatus.PARTIALLY_AVAILABLE:
            return 'partly_available';
        case MediaStatus.BLOCKLISTED:
            return 'blocklisted';
        case MediaStatus.AVAILABLE:
            return undefined;
        default:
            return inOpenRequest ? 'requested' : undefined;
    }
}

export const jellyseerrClient = new JellyseerrClient(
    () => config.SEERRURL,
    () => config.SEERRAPIKEY,
);

export type { JellyseerrSearchResult };

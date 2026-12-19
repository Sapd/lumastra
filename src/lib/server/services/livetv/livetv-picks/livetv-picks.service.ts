// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Live TV picks: what runs where.
 *
 * - Capture (`noteLiveProgrammeView`): while someone watches a channel, the
 *   programme on it is stored once and its `last_seen_at` moved at most every
 *   two minutes per session (start of playback and every heartbeat path end
 *   in `refreshPlaybackSession`).
 * - Compute (`computeAllLiveTvPicks`, the hourly `livetv-picks` task): one
 *   guide query for everyone, then per viewer: interests from their programme
 *   views and channel tunes, matched against the next 36 hours, stored in
 *   user_livetv_picks.
 * - Read (`loadLiveTvPicks`): the home page reads the stored rows for now and
 *   the next two hours. Nothing is inferred on a page load.
 *
 * @module server/services/livetv/livetv-picks/livetv-picks.service
 */

import type postgres from 'postgres';
import { config, DB_CLEANUP_LIVETV_WATCH_HISTORY_DAYS } from '$lib/server/config';
import { getDb } from '$lib/server/database/connection.js';
import {
    getCurrentProgrammeForFeed,
    listCurrentPicks,
    listGuideCandidates,
    listLineupTunes,
    listProgrammeViews,
    listUsersWithLiveTvViewing,
    pruneOldPickDismissals,
    pruneProgrammeViews,
    pruneStalePicks,
    replaceUserPicks,
    GUIDE_CANDIDATE_LIMIT,
    upsertProgrammeView,
    type PickReadRow,
} from '$lib/server/database/queries/livetv-picks.queries.js';
import { channelImageSet } from '$lib/server/services/image-descriptor/resources.js';
import { cacheManager, CACHE_NAMESPACES } from '$lib/server/cache/index.js';
import { Logger } from '$lib/server/utils/logger.js';
import type { ApiSurface } from '$lib/shared/api-urls.js';
import type { LiveTvPick, LiveTvPicksResponse } from '$lib/schemas/livetv-picks.js';
import { detectRepeats, normalizeGuideTitle } from '../guide-repeats.js';
import {
    hasInterests,
    inferInterests,
    markFixtureRepeats,
    matchGuide,
    selectForNow,
    SHOW_AHEAD_MS,
    type GuideCandidate,
    type LiveTvInterests,
    type PickReason,
} from './inference.js';

const logger = Logger.for('LiveTvPicks');

/** Days of viewing the interests are read from. */
export const PICKS_WINDOW_DAYS = 90;
/** How far ahead the task matches the guide. */
export const PICKS_HORIZON_HOURS = 36;
/** Past guide airings loaded to tell a replay from the live match. */
export const PICKS_LOOKBACK_HOURS = 48;
/** At most this often per session does a heartbeat touch the programme view. */
export const CAPTURE_INTERVAL_MS = 2 * 60_000;
/** Picks the home page shows at most (one prominent, one smaller). */
export const HOME_PICKS_LIMIT = 2;

// ---------------------------------------------------------------------------
// Time zone
// ---------------------------------------------------------------------------

/** The zone habits are read in: the server's `TZ`, else Europe/Berlin (as the guide tools). */
export function picksTimeZone(): string {
    const wanted = process.env.TZ?.trim() || 'Europe/Berlin';
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone: wanted });
        return wanted;
    } catch {
        return 'Europe/Berlin';
    }
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

const lastCapture = new Map<string, number>();
const MAX_TRACKED_SESSIONS = 5_000;

export interface CaptureSession {
    sessionId: string;
    userId?: string;
    feedId: string;
    kind?: 'playback' | 'preview';
}

/**
 * Remember the programme this session has on. Throttled per session; never
 * throws (a missed beat only shortens the measured time a little).
 */
export async function noteLiveProgrammeView(
    session: CaptureSession,
    now: number = Date.now(),
): Promise<void> {
    if (session.kind === 'preview' || !session.userId) return;
    if (
        now - (lastCapture.get(session.sessionId) ?? Number.NEGATIVE_INFINITY) <
        CAPTURE_INTERVAL_MS
    )
        return;
    lastCapture.set(session.sessionId, now);
    if (lastCapture.size > MAX_TRACKED_SESSIONS) {
        for (const [id, at] of lastCapture)
            if (now - at > CAPTURE_INTERVAL_MS * 10) lastCapture.delete(id);
    }
    const sql = getDb();
    if (!sql) return;
    try {
        const programme = await getCurrentProgrammeForFeed(sql, session.feedId);
        if (!programme || programme.end_time.getTime() <= programme.start_time.getTime()) return;
        const titleKey = normalizeGuideTitle(programme.title);
        if (!titleKey) return;
        await upsertProgrammeView(sql, session.userId, session.feedId, titleKey, programme);
    } catch (error) {
        logger.debug('Could not record the Live TV programme view', { error: String(error) });
    }
}

/** Test seam. */
export function resetLiveProgrammeCaptureThrottle(): void {
    lastCapture.clear();
}

// ---------------------------------------------------------------------------
// Compute
// ---------------------------------------------------------------------------

export interface ComputeStats {
    users: number;
    usersWithPicks: number;
    picks: number;
    candidates: number;
    /** Viewers skipped because reading or writing their rows failed. */
    failedUsers: number;
    /** The task was cancelled before every viewer was done. */
    aborted: boolean;
}

function toCandidates(
    rows: Awaited<ReturnType<typeof listGuideCandidates>>,
    timeZone: string,
): GuideCandidate[] {
    const base = rows.map((r) => ({
        title: r.title,
        description: r.description,
        genres: r.genres_text ? r.genres_text.split('|') : null,
        start: r.start_time,
        end: r.end_time,
        channelIds: [...new Set(r.channel_ids)],
    }));
    const flags = detectRepeats(
        base.map((c) => ({
            title: c.title,
            description: c.description,
            start_time: c.start,
            end_time: c.end,
            genres: c.genres?.join(' ') ?? null,
        })),
        { timeZone },
    );
    return markFixtureRepeats(
        base.map((c, i) => ({ ...c, repeat: flags[i] })),
        timeZone,
    );
}

/**
 * Recompute every viewer's picks. One guide query for all of them; per viewer
 * two small reads and one write. Viewers whose interests are empty get their
 * old picks cleared.
 */
export async function computeAllLiveTvPicks(
    sql: postgres.Sql,
    options: { signal?: AbortSignal; now?: number } = {},
): Promise<ComputeStats> {
    const timeZone = picksTimeZone();
    const now = options.now ?? Date.now();
    const userIds = await listUsersWithLiveTvViewing(sql, PICKS_WINDOW_DAYS);
    const stats: ComputeStats = {
        users: userIds.length,
        usersWithPicks: 0,
        picks: 0,
        candidates: 0,
        failedUsers: 0,
        aborted: false,
    };
    const interestsByUser = new Map<string, LiveTvInterests>();
    for (const userId of userIds) {
        if (options.signal?.aborted) break;
        // One viewer's bad row must not stop everyone else's picks.
        try {
            const [views, tunes] = await Promise.all([
                listProgrammeViews(sql, userId, PICKS_WINDOW_DAYS),
                listLineupTunes(sql, userId, PICKS_WINDOW_DAYS),
            ]);
            interestsByUser.set(
                userId,
                inferInterests(
                    views.map((v) => ({
                        title: v.title,
                        description: v.description,
                        genres: v.genres,
                        programmeStart: v.programme_start,
                        programmeEnd: v.programme_end,
                        watchedSeconds: v.watched_seconds,
                    })),
                    tunes.map((t) => ({ channelId: t.channel_id, watchedAt: t.watched_at })),
                    timeZone,
                ),
            );
        } catch (error) {
            stats.failedUsers++;
            logger.warn('Live TV picks: could not read a viewer', { userId, error: String(error) });
        }
    }

    const anyone = [...interestsByUser.values()].filter(hasInterests);
    const rows =
        anyone.length > 0 && !options.signal?.aborted
            ? await listGuideCandidates(sql, {
                  lookbackHours: PICKS_LOOKBACK_HOURS,
                  horizonHours: PICKS_HORIZON_HOURS,
                  showTitles: anyone.flatMap((i) => i.shows.map((s) => s.title)),
                  slotChannelIds: anyone.flatMap((i) => i.slots.map((s) => s.channelId)),
              })
            : [];
    if (rows.length >= GUIDE_CANDIDATE_LIMIT) {
        logger.warn(
            'Live TV picks: the guide candidate query hit its limit; late airings are missing',
            {
                limit: GUIDE_CANDIDATE_LIMIT,
            },
        );
    }
    const candidates = toCandidates(rows, timeZone).filter((c) => c.end.getTime() > now);
    stats.candidates = candidates.length;

    for (const [userId, interests] of interestsByUser) {
        if (options.signal?.aborted) break;
        try {
            const picks = hasInterests(interests)
                ? matchGuide(interests, candidates, timeZone)
                : [];
            await replaceUserPicks(
                sql,
                userId,
                picks.slice(0, 100).map((p) => ({
                    titleKey: p.titleKey,
                    title: p.title,
                    description: p.description,
                    start: p.start,
                    end: p.end,
                    channelIds: p.channelIds,
                    reason: p.reason,
                    reasonLabel: p.reason === 'slot' ? null : p.reasonLabel,
                    competition: p.competition,
                    home: p.fixture?.home ?? null,
                    away: p.fixture?.away ?? null,
                    score: p.score,
                })),
            );
            if (picks.length > 0) stats.usersWithPicks++;
            stats.picks += picks.length;
        } catch (error) {
            stats.failedUsers++;
            logger.warn("Live TV picks: could not store a viewer's picks", {
                userId,
                error: String(error),
            });
        }
    }
    stats.aborted = options.signal?.aborted === true;
    if (stats.aborted) return stats;

    await pruneStalePicks(sql, userIds);
    await pruneProgrammeViews(
        sql,
        new Date(now - DB_CLEANUP_LIVETV_WATCH_HISTORY_DAYS * 86_400_000),
    );
    await pruneOldPickDismissals(sql);
    return stats;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export interface PicksViewer {
    userId: string;
    hasLiveTvPermission: boolean;
    /** Age-restricted (kids) profile: no Live TV picks. */
    isAgeRestricted: boolean;
}

/** Live TV is on and this viewer may watch it: otherwise there is no card at all. */
export function picksAllowed(viewer: PicksViewer | null | undefined): viewer is PicksViewer {
    return (
        config.FEATURE_LIVETV === true &&
        // Picks come from the local lineup tables, which only the standalone source fills.
        config.LIVETV_SOURCE === 'standalone' &&
        !!viewer &&
        viewer.hasLiveTvPermission &&
        !viewer.isAgeRestricted
    );
}

const PICKS_CACHE_VERSION = 'v1';

function cacheKey(surface: ApiSurface): string {
    return `${PICKS_CACHE_VERSION}:home:${surface}`;
}

function toPick(row: PickReadRow, surface: ApiSurface, now: number): LiveTvPick {
    const live = row.start_time.getTime() <= now && now < row.end_time.getTime();
    const logoHref = row.logo_url
        ? channelImageSet(surface, row.channel_id, row.logo_url).primary?.href
        : undefined;
    return {
        titleKey: row.title_key,
        title: row.title,
        ...(row.description ? { description: row.description } : {}),
        start: row.start_time.toISOString(),
        end: row.end_time.toISOString(),
        live,
        reason: row.reason as PickReason,
        ...(row.reason_label ? { reasonLabel: row.reason_label } : {}),
        ...(row.competition ? { competition: row.competition } : {}),
        ...(row.home && row.away ? { home: row.home, away: row.away } : {}),
        channel: {
            id: row.channel_id,
            name: row.channel_name,
            ...(logoHref ? { logoHref } : {}),
        },
    };
}

/**
 * The viewer's picks for now and the next two hours. Cached per user for a
 * short while (the rows change hourly, "live now" by the minute); a dismissal
 * drops the entry.
 */
export async function loadLiveTvPicks(
    sql: postgres.Sql,
    viewer: PicksViewer,
    surface: ApiSurface,
    now: number = Date.now(),
): Promise<LiveTvPicksResponse> {
    const cache = cacheManager.for(CACHE_NAMESPACES.liveTvPicks);
    const key = cacheKey(surface);
    const cached = await cache
        .get<{
            rows: Array<
                Omit<PickReadRow, 'start_time' | 'end_time'> & { start: string; end: string }
            >;
        }>(key, viewer.userId)
        .catch(() => null);
    let rows: PickReadRow[];
    if (cached) {
        rows = cached.rows.map(({ start, end, ...rest }) => ({
            ...rest,
            start_time: new Date(start),
            end_time: new Date(end),
        }));
    } else {
        rows = await listCurrentPicks(sql, viewer.userId, SHOW_AHEAD_MS / 60_000 + 15);
        await cache
            .set(
                key,
                {
                    rows: rows.map(({ start_time, end_time, ...rest }) => ({
                        ...rest,
                        start: start_time.toISOString(),
                        end: end_time.toISOString(),
                    })),
                },
                undefined,
                viewer.userId,
            )
            .catch((error: unknown) =>
                logger.debug('Live TV picks cache write failed', { error: String(error) }),
            );
    }
    const chosen = selectForNow(
        rows.map((r) => ({ ...r, start: r.start_time, end: r.end_time, titleKey: r.title_key })),
        now,
        new Set(),
        HOME_PICKS_LIMIT,
    );
    return { picks: chosen.map((r) => toPick(r, surface, now)) };
}

/** Forget the cached picks of this user (after a dismissal). */
export async function forgetLiveTvPicksCache(userId: string): Promise<void> {
    const cache = cacheManager.for(CACHE_NAMESPACES.liveTvPicks);
    await Promise.all(
        (['internal', 'v1'] as const).map((surface) =>
            cache.delete(cacheKey(surface), userId).catch(() => undefined),
        ),
    );
}

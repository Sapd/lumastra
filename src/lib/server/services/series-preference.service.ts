// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * series-preference.service.ts — the one writer of a user's per-series choice:
 * `following` (explicit follow flag), `muted` ("Not interested") or `none`.
 *
 * The two flags are mutually exclusive: every change deletes the other flag in
 * the same transaction, under a per-(user, series) advisory lock so two
 * concurrent writes cannot leave both behind. Legacy rows that hold both are
 * read as `following` (explicit beats a mute, as in `effectiveFollow`) and are
 * repaired by the next write.
 *
 * See docs/superpowers/specs/2026-12-10-series-follow-preferences-design.md.
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id.js';
import { cacheManager, CACHE_NAMESPACES } from '$lib/server/cache';
import { withTx } from '$lib/server/database/with-tx.js';
import {
    getSeriesFollowStateForUser,
    isAiringStatus,
} from '$lib/server/database/queries/new-release-episodes.queries.js';
import {
    deleteSeriesFollow,
    deleteSeriesMuteAllKeys,
    getSeriesFlagPresence,
    getUsernameById,
    listSeriesPreferenceRows,
    markSeriesNewEpisodeNotificationsRead,
} from '$lib/server/database/queries/series-preferences.queries.js';
import { setFlag } from '$lib/server/database/queries/user-media-flags.queries.js';
import { upsertExcludedSeries } from '$lib/server/database/queries/user-excluded-series.queries.js';
import { invalidateExcludedSeriesCache } from '$lib/server/utils/excluded-series.js';
import { Logger } from '$lib/server/utils/logger.js';
import {
    effectiveFollow,
    type EffectiveFollow,
    type FollowReason,
    type SeriesFollowState,
} from './new-release-rule.js';
import { SERIES_INTEREST_MOMENT_GAP_SECONDS } from './series-interest.service.js';

const logger = Logger.for('SeriesPreference');

export type SeriesChoice = 'none' | 'following' | 'muted';

export interface SeriesPreference {
    choice: SeriesChoice;
    effective: EffectiveFollow;
    reason: 'explicit' | 'watched' | 'watchlist' | 'none';
    /** Distinct watched episodes (what the user recognises), not viewing moments. */
    watchedEpisodeCount: number;
}

const REASON_NAME: Record<FollowReason, SeriesPreference['reason']> = {
    followed: 'explicit',
    watched: 'watched',
    watchlist: 'watchlist',
};

/**
 * The upcoming-episodes list includes followed series, so a follow change must
 * not wait out that list's per-user cache. Best-effort: a failed delete only
 * leaves the list stale until its TTL.
 */
export async function invalidateUpcoming(userId: string): Promise<void> {
    try {
        await cacheManager.for(CACHE_NAMESPACES.upcomingEpisodes).deleteUserCache(userId);
    } catch {
        // stale for at most the cache TTL
    }
}

/** Drop the caches a choice change makes stale. Best-effort, after the commit. */
async function invalidateAfterChange(sql: postgres.Sql, userId: UserId): Promise<void> {
    try {
        const username = await getUsernameById(sql, userId);
        await invalidateExcludedSeriesCache(userId, username ?? undefined);
    } catch (err) {
        logger.warn('excluded-series cache invalidation failed', {
            error: err instanceof Error ? err.message : String(err),
        });
    }
    await invalidateUpcoming(userId);
    try {
        await cacheManager.for(CACHE_NAMESPACES.newEpisodes).deleteUserCache(userId);
    } catch {
        // stale for at most the cache TTL
    }
}

function choiceOf(presence: { followed: boolean; muted: boolean }): SeriesChoice {
    // Explicit follow outranks a mute when legacy data holds both.
    if (presence.followed) return 'following';
    return presence.muted ? 'muted' : 'none';
}

/**
 * The stored choice of one (user, series): the follow flag, or the mute under
 * the catalog uuid or a `tv:<tmdb>` key that resolves to the series.
 * `hasRow` tells whether any flag row exists (the undo path of a series the
 * user can no longer access).
 */
export async function getStoredSeriesChoice(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
): Promise<{ choice: SeriesChoice; hasRow: boolean }> {
    const presence = await getSeriesFlagPresence(sql, userId, seriesId);
    return { choice: choiceOf(presence), hasRow: presence.followed || presence.muted };
}

function emptyState(seriesId: string): SeriesFollowState {
    return {
        seriesId,
        watchedEpisodeCount: 0,
        watchedMomentCount: 0,
        lastWatchedAt: null,
        newestWatchedAirDate: null,
        explicitlyFollowed: false,
        inWatchlist: false,
        airing: null,
    };
}

/** The stored choice and what the user effectively gets (same rule as For You and the notifier). */
export async function getSeriesPreference(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
): Promise<SeriesPreference> {
    const presence = await getSeriesFlagPresence(sql, userId, seriesId);
    const row = await getSeriesFollowStateForUser(
        sql,
        userId,
        seriesId,
        SERIES_INTEREST_MOMENT_GAP_SECONDS,
    );
    const state: SeriesFollowState = row
        ? {
              seriesId,
              watchedEpisodeCount: row.watched_episode_count,
              watchedMomentCount: row.watched_moment_count,
              lastWatchedAt: row.last_watched_at,
              newestWatchedAirDate: row.newest_watched_air_date,
              explicitlyFollowed: false,
              inWatchlist: row.in_watchlist,
              airing: isAiringStatus(row.series_status),
          }
        : emptyState(seriesId);
    // The flag read above is authoritative (it also covers a series row the
    // follow-state query skips, e.g. one that is not active).
    state.explicitlyFollowed = presence.followed;
    const result = effectiveFollow(state, presence.muted);
    return {
        choice: choiceOf(presence),
        effective: result.effective,
        reason: result.reason ? REASON_NAME[result.reason] : 'none',
        watchedEpisodeCount: state.watchedEpisodeCount,
    };
}

/** Run `fn` in a transaction holding the per-(user, series) advisory lock. */
async function withSeriesLock<T>(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
    fn: (tx: postgres.Sql) => Promise<T>,
): Promise<T> {
    return withTx(sql, async (tx) => {
        await tx`
            SELECT pg_advisory_xact_lock(
                hashtext('series-pref'),
                hashtext(${userId}::text || ':' || LOWER(${seriesId}::text))
            )
        `;
        return fn(tx);
    });
}

/**
 * Set the choice. Setting a `following` or `none` that is already stored (and no
 * legacy double flag) is a no-op: nothing is written, marked read or invalidated.
 * Muting an already muted series is NOT: it re-writes the mute as a fresh row
 * under the catalog key, so its time is that of THIS mute (a series replayed
 * since the first mute can be hidden again) and a `tv:<tmdb>` mute is
 * normalised to the key the Not interested list reads.
 */
export async function setSeriesPreference(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
    choice: SeriesChoice,
): Promise<SeriesPreference> {
    const changed = await withSeriesLock(sql, userId, seriesId, async (tx) => {
        const presence = await getSeriesFlagPresence(tx, userId, seriesId);
        const bothFlags = presence.followed && presence.muted;
        if (choice !== 'muted' && !bothFlags && choiceOf(presence) === choice) return false;

        if (choice === 'following') {
            await deleteSeriesMuteAllKeys(tx, userId, seriesId);
            await setFlag.execute(tx, {
                userId,
                targetId: seriesId.toLowerCase(),
                targetType: 'series',
                flagType: 'series_episode_notifications',
            });
        } else if (choice === 'muted') {
            await deleteSeriesFollow(tx, userId, seriesId);
            // Delete first so the row is fresh: its created_at is the time of THIS mute.
            await deleteSeriesMuteAllKeys(tx, userId, seriesId);
            await upsertExcludedSeries.execute(tx, {
                userId,
                seriesName: '',
                mediaId: seriesId.toLowerCase(),
            });
            await markSeriesNewEpisodeNotificationsRead(tx, userId, seriesId);
        } else {
            await deleteSeriesFollow(tx, userId, seriesId);
            await deleteSeriesMuteAllKeys(tx, userId, seriesId);
        }
        return true;
    });
    if (changed) await invalidateAfterChange(sql, userId);
    return getSeriesPreference(sql, userId, seriesId);
}

/**
 * Delete only the explicit follow (the legacy "unfollow"): a mute, if any, stays.
 * Same lock as `setSeriesPreference`, so it cannot interleave with a concurrent
 * write of the other flag.
 */
export async function clearSeriesFollow(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
): Promise<void> {
    const removed = await withSeriesLock(sql, userId, seriesId, (tx) =>
        deleteSeriesFollow(tx, userId, seriesId),
    );
    if (removed > 0) await invalidateAfterChange(sql, userId);
}

/**
 * Delete only the mute, under every key that resolves to the series (the legacy
 * "un-exclude"): an explicit follow, if any, stays. Same lock as
 * `setSeriesPreference`.
 */
export async function clearSeriesMute(
    sql: postgres.Sql,
    userId: UserId,
    seriesId: string,
): Promise<void> {
    const removed = await withSeriesLock(sql, userId, seriesId, (tx) =>
        deleteSeriesMuteAllKeys(tx, userId, seriesId),
    );
    if (removed > 0) await invalidateAfterChange(sql, userId);
}

export class InvalidSeriesPreferenceCursorError extends Error {
    constructor() {
        super('Invalid cursor');
        this.name = 'InvalidSeriesPreferenceCursorError';
    }
}

function encodeCursor(row: { created_at: string; flag_id: string }): string {
    return Buffer.from(JSON.stringify([row.created_at, row.flag_id])).toString('base64url');
}

const TIMESTAMP_TEXT = /^\d{4}-\d{2}-\d{2}[ T][0-9:.]+(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The shape check above admits impossible dates (month 13, hour 99), which
 * Postgres rejects with an error (a 500). Check the components are real.
 */
function isPossibleTimestamp(text: string): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?/.exec(text);
    if (!m) return false;
    const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as [
        number,
        number,
        number,
        number,
        number,
        number,
    ];
    if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
    const offset = /[+-](\d{2})(?::?(\d{2}))?$/.exec(text.slice(19));
    if (offset && (Number(offset[1]) > 15 || Number(offset[2] ?? 0) > 59)) return false;
    // Day 0 or past the month's end: Date.UTC rolls over, so compare back.
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCMonth() === month - 1 && day >= 1 && date.getUTCDate() === day;
}

function decodeCursor(cursor: string): { createdAt: string; id: string } {
    try {
        const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
        if (
            Array.isArray(parsed) &&
            typeof parsed[0] === 'string' &&
            typeof parsed[1] === 'string' &&
            TIMESTAMP_TEXT.test(parsed[0]) &&
            isPossibleTimestamp(parsed[0]) &&
            UUID_TEXT.test(parsed[1])
        ) {
            return { createdAt: parsed[0], id: parsed[1] };
        }
    } catch {
        // fall through
    }
    throw new InvalidSeriesPreferenceCursorError();
}

/**
 * A page of the user's series with one stored choice, newest first. Not
 * access-filtered here (the endpoint blanks titles the user may not see); a
 * deleted series is listed as `{ title: '', available: false }` so the UI can
 * still offer to clear it.
 */
export async function listSeriesPreferences(
    sql: postgres.Sql,
    userId: UserId,
    opts: { choice: 'following' | 'muted'; limit: number; cursor?: string },
): Promise<{
    items: { seriesId: string; title: string; available: boolean }[];
    nextCursor: string | null;
}> {
    const rows = await listSeriesPreferenceRows(sql, userId, {
        flagType: opts.choice === 'following' ? 'series_episode_notifications' : 'series_excluded',
        limit: opts.limit + 1,
        after: opts.cursor ? decodeCursor(opts.cursor) : null,
    });
    const page = rows.slice(0, opts.limit);
    const last = page[page.length - 1];
    return {
        items: page.map((r) => ({ seriesId: r.series_id, title: r.title, available: r.available })),
        nextCursor: rows.length > opts.limit && last ? encodeCursor(last) : null,
    };
}

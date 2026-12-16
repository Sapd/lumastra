// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The writes the assistant can make to a user's own data, by media id.
 *
 * One implementation for both paths that reach them: a tool acting directly
 * in the turn, and the confirm endpoint executing a pending action. Each goes
 * through the same service the UI uses, and each service gates on `user`, so
 * access is re-checked at the moment of the write, not when it was proposed.
 *
 * @module server/assistant/assistant-writes
 */

import type postgres from 'postgres';
import { z } from 'zod';
import { ratingManager } from '$lib/server/services/rating-manager.service.js';
import { markUnwatchedOp, markWatchedOp } from '$lib/server/services/watched-state-ops.js';
import { watchlistManager } from '$lib/server/services/watchlist-manager.service.js';
import type { UserContext } from '$lib/server/types.js';

/** A resolved title as a pending action stores it. */
export const WriteTargetSchema = z.strictObject({
    mediaId: z.string().min(1).max(64),
    mediaType: z.enum(['movie', 'tv']),
    title: z.string().min(1).max(300),
});
export type WriteTarget = z.infer<typeof WriteTargetSchema>;

export interface WriteDeps {
    sql: postgres.Sql;
    user: UserContext;
}

/** `not_found` covers "does not exist" and "may not be seen": never split them. */
export type WriteStatus = 'changed' | 'noop' | 'not_found';

export function isAccessOrResolveError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    return err.name === 'MediaAccessDeniedError' || err.name === 'MediaNotResolvableError';
}

export async function applyWatchlist(
    deps: WriteDeps,
    op: 'add' | 'remove',
    target: WriteTarget,
): Promise<WriteStatus> {
    if (op === 'add') {
        try {
            const result = await watchlistManager.addItem({
                sql: deps.sql,
                userId: deps.user.userId,
                externalIds: { internal: target.mediaId },
                mediaType: target.mediaType,
                title: target.title,
                user: deps.user,
            });
            if (!result.mediaId) return 'not_found';
            return result.alreadyPresent === true ? 'noop' : 'changed';
        } catch (err) {
            if (isAccessOrResolveError(err)) return 'not_found';
            throw err;
        }
    }
    const result = await watchlistManager.removeItem({
        sql: deps.sql,
        userId: deps.user.userId,
        externalIds: { internal: target.mediaId },
        mediaType: target.mediaType,
    });
    if (!result.mediaId) return 'not_found';
    return result.removed === true ? 'changed' : 'noop';
}

export async function applyWatched(
    deps: WriteDeps,
    target: WriteTarget,
    watched: boolean,
): Promise<WriteStatus> {
    const result = watched
        ? await markWatchedOp(deps.user.userId, target.mediaId, deps.user)
        : await markUnwatchedOp(deps.user.userId, target.mediaId, deps.user);
    return result.kind === 'denied' ? 'not_found' : 'changed';
}

export interface RatingOutcome {
    status: WriteStatus;
    /** True when a rating was set where there was none before. */
    wasNewRating?: boolean;
}

export async function applyRating(
    deps: WriteDeps,
    target: WriteTarget,
    rating: number | null,
): Promise<RatingOutcome> {
    // Rating is not offered to age-restricted profiles anywhere in the app.
    if (deps.user.isAgeRestricted) return { status: 'not_found' };
    try {
        if (rating === null) {
            const { cleared } = await ratingManager.clearRating({
                externalIds: { internal: target.mediaId },
                mediaType: target.mediaType,
                title: target.title,
                user: deps.user,
            });
            return { status: cleared ? 'changed' : 'noop' };
        }
        const result = await ratingManager.recordRating({
            username: deps.user.username,
            externalIds: { internal: target.mediaId },
            mediaType: target.mediaType,
            rating,
            title: target.title,
            ratingStyle: 'stars',
            context: 'Rated via the assistant',
            user: deps.user,
        });
        return { status: 'changed', wasNewRating: result.wasNewRating };
    } catch (err) {
        if (isAccessOrResolveError(err)) return { status: 'not_found' };
        throw err;
    }
}

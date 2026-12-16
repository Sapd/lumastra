// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Executors for pending assistant actions: what happens when the user clicks
 * Confirm (or Undo) on a card.
 *
 * Nothing here trusts what was stored at proposal time beyond "this is what
 * the user was shown". Every executor validates its payload again and writes
 * through a service that checks access for the user who is confirming NOW:
 * a title that moved into a library group the user may no longer see, a
 * revoked device grant or a withdrawn request permission all refuse here.
 *
 * Only `executePendingAction` may be called from outside, and only by the
 * confirm endpoint, after it has consumed the action.
 *
 * @module server/assistant/action-executors
 */

import type { RequestEvent } from '@sveltejs/kit';
import type postgres from 'postgres';
import { z } from 'zod';
import type { AssistantActionOutcome } from '$lib/schemas/assistant-ui.js';
import { sendDeviceCommandForEvent } from '$lib/server/api/defs/devices/device-command-send.js';
import { config } from '$lib/server/config';
import { checkMediaAccess } from '$lib/server/middleware/media-access.js';
import { checkRateLimit, peekRateLimit } from '$lib/server/middleware/valkey-rate-limit.js';
import { requestManager } from '$lib/server/services/request-manager.service.js';
import type { UserContext } from '$lib/server/types.js';
import { Logger } from '$lib/server/utils/logger';
import { readResolvableExternalIds } from './assistant-tools/create-request.tool.js';
import {
    applyRating,
    applyWatched,
    applyWatchlist,
    WriteTargetSchema,
    type WriteStatus,
} from './assistant-writes.js';
import type { PendingAction } from './pending-actions.js';

const logger = Logger.for('AssistantActions');

export interface ActionDeps {
    user: UserContext;
    sql: postgres.Sql;
    event: RequestEvent;
}

const ItemsSchema = z.array(WriteTargetSchema).min(1).max(20);
const WatchlistPayload = z.strictObject({ op: z.enum(['add', 'remove']), items: ItemsSchema });
const MarkWatchedPayload = z.strictObject({ watched: z.boolean(), items: ItemsSchema });
const SetRatingPayload = z.strictObject({
    item: WriteTargetSchema,
    rating: z.number().int().min(1).max(10).nullable(),
});
const CreateRequestPayload = z.strictObject({ item: WriteTargetSchema });
const PlayOnDevicePayload = z.strictObject({
    deviceSessionId: z.string().min(1).max(128),
    /** A movie, a series, or one episode (its own id). */
    item: z.strictObject({
        ...WriteTargetSchema.shape,
        mediaType: z.enum(['movie', 'tv', 'episode']),
    }),
});

/** One request per user and title per minute, also across double clicks on two tabs. */
const REQUEST_DEDUPE_SECONDS = 60;

const INVALID: AssistantActionOutcome = {
    ok: false,
    code: 'invalid',
    message: 'This action could not be read. Nothing was changed.',
};
const NOT_FOUND: AssistantActionOutcome = {
    ok: false,
    code: 'not_found',
    message: 'That title is not available to you any more. Nothing was changed.',
};

function tally(statuses: WriteStatus[]): AssistantActionOutcome {
    const changed = statuses.filter((s) => s === 'changed').length;
    const missing = statuses.filter((s) => s === 'not_found').length;
    if (changed === 0 && missing === statuses.length) return NOT_FOUND;
    if (changed === 0) {
        return { ok: true, code: 'noop', message: 'Nothing needed to change.' };
    }
    return {
        ok: true,
        code: missing > 0 ? 'partial' : 'done',
        message:
            missing > 0
                ? `Done for ${changed} of ${statuses.length} titles; the others are not available to you.`
                : 'Done.',
    };
}

async function runWatchlist(payload: unknown, deps: ActionDeps): Promise<AssistantActionOutcome> {
    const parsed = WatchlistPayload.safeParse(payload);
    if (!parsed.success) return INVALID;
    const statuses: WriteStatus[] = [];
    for (const item of parsed.data.items) {
        statuses.push(await applyWatchlist(deps, parsed.data.op, item));
    }
    return tally(statuses);
}

async function runMarkWatched(payload: unknown, deps: ActionDeps): Promise<AssistantActionOutcome> {
    const parsed = MarkWatchedPayload.safeParse(payload);
    if (!parsed.success) return INVALID;
    const statuses: WriteStatus[] = [];
    for (const item of parsed.data.items) {
        statuses.push(await applyWatched(deps, item, parsed.data.watched));
    }
    return tally(statuses);
}

async function runSetRating(payload: unknown, deps: ActionDeps): Promise<AssistantActionOutcome> {
    const parsed = SetRatingPayload.safeParse(payload);
    if (!parsed.success) return INVALID;
    const outcome = await applyRating(deps, parsed.data.item, parsed.data.rating);
    return tally([outcome.status]);
}

async function runCreateRequest(
    payload: unknown,
    deps: ActionDeps,
): Promise<AssistantActionOutcome> {
    const parsed = CreateRequestPayload.safeParse(payload);
    if (!parsed.success) return INVALID;
    const { item } = parsed.data;
    const { user, sql } = deps;

    if (!requestManager.canRequest(user)) {
        return {
            ok: false,
            code: 'not_permitted',
            message: 'You may not submit requests. Nothing was requested.',
        };
    }
    // The title must still be one this user may see.
    if (!(await checkMediaAccess(sql, item.mediaId, user))) return NOT_FOUND;

    const externalIds = await readResolvableExternalIds(sql, item.mediaId);
    if (!externalIds) {
        return {
            ok: false,
            code: 'unresolvable',
            message: `"${item.title}" has no TMDB id on record, so it cannot be requested.`,
        };
    }

    const dedupeKey = `assistant-create-request:${user.userId}:${item.mediaId}`;
    const dedupe = await peekRateLimit(dedupeKey, 1, REQUEST_DEDUPE_SECONDS);
    if (!dedupe.allowed) {
        return {
            ok: true,
            code: 'noop',
            message: `"${item.title}" was already requested a moment ago.`,
        };
    }

    // The SAME sequence `POST /api/v1/requests` runs: permission, rate limit,
    // TMDB resolve, quota, create. Do not rebuild any step of it here.
    const outcome = await requestManager.createRequest({
        user,
        effectiveUsername: user.username,
        rateLimitScope: 'assistant',
        externalIds,
        mediaType: item.mediaType,
    });
    switch (outcome.kind) {
        case 'created':
            await checkRateLimit(dedupeKey, 1, REQUEST_DEDUPE_SECONDS);
            return {
                ok: true,
                code: 'requested',
                message: `"${item.title}" was requested. It is not available yet: the admin has to add it first.`,
            };
        case 'not_permitted':
            return {
                ok: false,
                code: 'not_permitted',
                message: 'You may not submit requests. Nothing was requested.',
            };
        case 'rate_limited':
            return {
                ok: false,
                code: 'rate_limited',
                message:
                    'Too many requests in a short time. Nothing was requested; try again in a minute.',
            };
        case 'quota_exceeded':
            return {
                ok: false,
                code: 'quota_exceeded',
                message: `Your ${outcome.bucket} request quota is used up (${outcome.used} of ${outcome.limit}, resets in ${outcome.days} day(s)). Nothing was requested.`,
            };
        case 'dependency_unavailable':
            return {
                ok: false,
                code: 'unavailable',
                message: 'Request management is not reachable right now. Nothing was requested.',
            };
        case 'unresolvable':
            return {
                ok: false,
                code: 'unresolvable',
                message: `"${item.title}" could not be matched to a TMDB entry, so it cannot be requested.`,
            };
        case 'already_requested':
            return {
                ok: true,
                code: 'noop',
                message: `"${item.title}" is already requested or available.`,
            };
        case 'create_failed':
            logger.warn('Assistant request rejected by the request manager', {
                error: outcome.error,
            });
            return {
                ok: false,
                code: 'failed',
                message: 'The request could not be submitted. Nothing was requested.',
            };
    }
}

async function runPlayOnDevice(
    payload: unknown,
    deps: ActionDeps,
): Promise<AssistantActionOutcome> {
    const parsed = PlayOnDevicePayload.safeParse(payload);
    if (!parsed.success) return INVALID;
    if (!config.FEATURE_DEVICE_AUTH) {
        return {
            ok: false,
            code: 'unavailable',
            message: 'Device remote control is not available. Nothing was started.',
        };
    }
    const { deviceSessionId, item } = parsed.data;
    // The title must still be one this user may see. Checked here, explicitly:
    // the device-command path below checks that the user may control the
    // DEVICE, and what it checks about the item depends on the target (an
    // external Jellyfin client has its own path), so it is not relied on for
    // this.
    if (!(await checkMediaAccess(deps.sql, item.mediaId, deps.user))) {
        return {
            ok: false,
            code: 'not_found',
            message: 'That device or title is not available to you any more. Nothing was started.',
        };
    }
    const response = await sendDeviceCommandForEvent(deps.event, deviceSessionId, {
        type: 'media.play',
        args: {
            kind: item.mediaType === 'tv' ? 'series' : item.mediaType,
            itemId: item.mediaId,
            mode: 'play',
            resume: true,
        },
    });
    if (response.ok) {
        return { ok: true, code: 'sent', message: `Sent "${item.title}" to the device.` };
    }
    if (response.status === 404) {
        return {
            ok: false,
            code: 'not_found',
            message: 'That device or title is not available to you any more. Nothing was started.',
        };
    }
    if (response.status === 409) {
        return {
            ok: false,
            code: 'device_unavailable',
            message: 'The device cannot play this right now. Nothing was started.',
        };
    }
    if (response.status === 429) {
        return {
            ok: false,
            code: 'rate_limited',
            message: 'Too many commands in a short time. Nothing was started.',
        };
    }
    return {
        ok: false,
        code: 'failed',
        message: 'The command could not be sent. Nothing was started.',
    };
}

/**
 * Run a consumed pending action for the user of this request. Never throws:
 * an unexpected error is reported as "failed, nothing guaranteed".
 */
export async function executePendingAction(
    action: PendingAction,
    deps: ActionDeps,
): Promise<AssistantActionOutcome> {
    try {
        switch (action.kind) {
            case 'watchlist':
                return await runWatchlist(action.payload, deps);
            case 'mark_watched':
                return await runMarkWatched(action.payload, deps);
            case 'set_rating':
                return await runSetRating(action.payload, deps);
            case 'create_request':
                return await runCreateRequest(action.payload, deps);
            case 'play_on_device':
                return await runPlayOnDevice(action.payload, deps);
            default:
                return INVALID;
        }
    } catch (err) {
        logger.error(
            'Pending assistant action failed',
            err instanceof Error ? err : new Error(String(err)),
        );
        return {
            ok: false,
            code: 'failed',
            message:
                'That did not work. Please check whether anything changed before trying again.',
        };
    }
}

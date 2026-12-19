// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/me/livetv-pick-dismissal.ts — PUT /api/v1/me/livetv-picks/dismissal
 *
 * "Not interested": stop suggesting this airing (title + start), on every
 * device. Other airings of the same programme are still suggested.
 *
 * Auth: {kind:'user'}. Feature gate: FEATURE_LIVETV.
 */

import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { getDb } from '$lib/server/database/connection.js';
import { dismissPick } from '$lib/server/database/queries/livetv-picks.queries.js';
import {
    forgetLiveTvPicksCache,
    picksAllowed,
} from '$lib/server/services/livetv/livetv-picks/livetv-picks.service.js';

/** Only an airing that can still be on the home page: from a day ago to three days ahead. */
const DISMISS_PAST_MS = 24 * 60 * 60_000;
const DISMISS_AHEAD_MS = 3 * 24 * 60 * 60_000;
import { LiveTvPickDismissalBodySchema } from '$lib/schemas/livetv-picks.js';

export const def = defineEndpoint({
    docs: {
        PUT: {
            tags: ['Live TV'],
            summary: 'Dismiss a Live TV pick',
            stability: 'beta',
            auth: 'bearer',
            description:
                'Stops suggesting one airing (the `titleKey` and `start` of a pick). `start` must lie between ' +
                'one day ago and three days ahead. A no-op for callers without Live TV picks. ' +
                'Requires `FEATURE_LIVETV`.',
            body: LiveTvPickDismissalBodySchema,
            responses: {
                204: 'Dismissed',
                401: 'Authentication required',
                404: 'Live TV not enabled',
                422: '`start` outside the window a pick can have',
                503: 'Database unavailable',
            },
        },
    },
    auth: { kind: 'feature', flag: 'FEATURE_LIVETV', then: { kind: 'user' } },
    request: { body: LiveTvPickDismissalBodySchema },
    handlers: {
        PUT: async (event, ctx) => {
            const user = event.locals.user;
            if (!user) return ApiProblem.unauthorized();
            const viewer = {
                userId: user.userId,
                hasLiveTvPermission: user.hasLiveTvPermission === true,
                isAgeRestricted: user.isAgeRestricted === true,
            };
            // Gated like the read: a viewer who gets no picks has nothing to dismiss.
            if (!picksAllowed(viewer)) return new Response(null, { status: 204 });
            const body = ctx.input!.body;
            const start = new Date(body.start);
            const offset = start.getTime() - Date.now();
            if (offset < -DISMISS_PAST_MS || offset > DISMISS_AHEAD_MS) {
                return ApiProblem.validationFailed('start is outside the window a pick can have');
            }
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database unavailable');
            await dismissPick(sql, user.userId, body.titleKey, start);
            await forgetLiveTvPicksCache(user.userId);
            return new Response(null, { status: 204 });
        },
    },
});

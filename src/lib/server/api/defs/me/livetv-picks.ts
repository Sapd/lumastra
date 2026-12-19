// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/me/livetv-picks.ts — GET /api/v1/me/livetv-picks
 *
 * Live TV programmes the viewer probably wants that are on now or start
 * within two hours: a match of a club they follow, a league they watch, a
 * programme they watch regularly, or what their usual channel shows at their
 * usual time. Precomputed hourly from the viewer's own Live TV viewing; this
 * endpoint only reads. Empty for viewers without Live TV and for
 * age-restricted profiles.
 *
 * Auth: {kind:'user'}. Feature gate: FEATURE_LIVETV.
 */

import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { getDb } from '$lib/server/database/connection.js';
import {
    loadLiveTvPicks,
    picksAllowed,
} from '$lib/server/services/livetv/livetv-picks/livetv-picks.service.js';
import { LiveTvPicksResponseSchema } from '$lib/schemas/livetv-picks.js';
import { typedJson } from '$lib/server/utils/typed-response.js';

export const def = defineEndpoint({
    docs: {
        GET: {
            tags: ['Live TV'],
            summary: 'Get my Live TV picks',
            stability: 'beta',
            auth: 'bearer',
            description:
                'Up to two Live TV programmes the caller probably wants, on now or starting within ' +
                'two hours, derived from their own Live TV viewing. `channel.id` plays with the Live TV ' +
                'start endpoint. Empty for callers without Live TV access and for age-restricted profiles. ' +
                'Requires `FEATURE_LIVETV`.',
            responses: {
                200: { schema: LiveTvPicksResponseSchema, description: 'Picks, best first' },
                401: 'Authentication required',
                404: 'Live TV not enabled',
                503: 'Database unavailable',
            },
        },
    },
    auth: { kind: 'feature', flag: 'FEATURE_LIVETV', then: { kind: 'user' } },
    handlers: {
        GET: async (event, ctx) => {
            const user = event.locals.user;
            if (!user) return ApiProblem.unauthorized();
            const viewer = {
                userId: user.userId,
                hasLiveTvPermission: user.hasLiveTvPermission === true,
                isAgeRestricted: user.isAgeRestricted === true,
            };
            if (!picksAllowed(viewer)) return typedJson(LiveTvPicksResponseSchema, { picks: [] });
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database unavailable');
            return typedJson(
                LiveTvPicksResponseSchema,
                await loadLiveTvPicks(sql, viewer, ctx.surface),
            );
        },
    },
});

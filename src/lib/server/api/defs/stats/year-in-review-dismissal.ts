// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/stats/year-in-review-dismissal.ts — PUT /api/v1/me/year-in-review/dismissal
 *
 * "Don't show again": the year-in-review popup stops opening by itself for
 * that year, on every device. The stats page can still open it.
 */

import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { getDb } from '$lib/server/database/connection.js';
import { dismissYearInReview } from '$lib/server/database/queries/year-in-review.queries.js';
import { YearInReviewDismissalBodySchema } from '$lib/schemas/year-in-review.js';
import { reviewYearFor } from '$lib/shared/year-in-review.js';

export const def = defineEndpoint({
    docs: {
        PUT: {
            tags: ['Stats'],
            summary: 'Dismiss the year in review',
            stability: 'beta',
            auth: 'bearer',
            description:
                'Stops the year-in-review popup from opening by itself for the given year. ' +
                'Only the year currently on offer (see GET) can be dismissed. ' +
                'Requires `FEATURE_YEAR_IN_REVIEW`.',
            body: YearInReviewDismissalBodySchema,
            responses: {
                204: 'Dismissed',
                401: 'Authentication required',
                404: 'Feature not enabled',
                422: 'Not the year on offer',
                503: 'Database unavailable',
            },
        },
    },
    auth: { kind: 'feature', flag: 'FEATURE_YEAR_IN_REVIEW', then: { kind: 'user' } },
    request: { body: YearInReviewDismissalBodySchema },
    handlers: {
        PUT: async (event, ctx) => {
            const user = event.locals.user;
            if (!user) return ApiProblem.unauthorized();
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database unavailable');
            const year = ctx.input!.body.year;
            // Only the year on offer: a stored dismissal means "saw it, declined".
            if (year !== reviewYearFor(new Date())) {
                return ApiProblem.validationFailed('Only the year on offer can be dismissed');
            }
            await dismissYearInReview(sql, user.userId, year);
            return new Response(null, { status: 204 });
        },
    },
});

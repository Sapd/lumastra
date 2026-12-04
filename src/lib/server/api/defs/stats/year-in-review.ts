// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/stats/year-in-review.ts — GET /api/v1/me/year-in-review
 *
 * The current user's year in review ("Wrapped"), video only. December offers
 * the year that is ending, January the year just finished; other months answer
 * with no `year` and no `review`. `dismissed` says whether the user chose
 * "Don't show again" for that year — the review is still returned, so the
 * stats page can reopen it.
 *
 * Auth: {kind:'user'}. Feature gate: FEATURE_YEAR_IN_REVIEW.
 */

import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { getDb } from '$lib/server/database/connection.js';
import {
    buildSearchAccessContext,
    searchAccessBoundary,
} from '$lib/server/utils/search-access-context.js';
import { accessFingerprint } from '$lib/server/services/personal-stats.service.js';
import { buildYearInReview } from '$lib/server/services/year-in-review.service.js';
import { isYearInReviewDismissed } from '$lib/server/database/queries/year-in-review.queries.js';
import { cacheManager, CACHE_NAMESPACES, buildVersionedCacheKey } from '$lib/server/cache/index.js';
import { reviewYearFor } from '$lib/shared/year-in-review.js';
import {
    YearInReviewResponseSchema,
    type YearInReview,
    type YearInReviewResponse,
} from '$lib/schemas/year-in-review.js';
import { toUserId } from '$lib/shared/user-id.js';
import { Logger } from '$lib/server/utils/logger.js';
import { typedJson } from '$lib/server/utils/typed-response.js';

const logger = Logger.for('YearInReview');

export const def = defineEndpoint({
    docs: {
        GET: {
            tags: ['Stats'],
            summary: 'Get the year in review',
            stability: 'beta',
            auth: 'bearer',
            description:
                "The current user's year of video viewing, for the year-in-review popup. " +
                'Offered in December (the year ending) and January (the year just finished); ' +
                'other months return neither `year` nor `review`. `review` is also absent when ' +
                'the year has under 5 hours or 3 titles of viewing. ' +
                'Requires `FEATURE_YEAR_IN_REVIEW`.',
            responses: {
                200: { schema: YearInReviewResponseSchema, description: 'Year in review' },
                401: 'Authentication required',
                404: 'Feature not enabled',
                503: 'Database unavailable',
            },
        },
    },
    auth: { kind: 'feature', flag: 'FEATURE_YEAR_IN_REVIEW', then: { kind: 'user' } },
    handlers: {
        GET: async (event, ctx) => {
            const user = event.locals.user;
            if (!user) return ApiProblem.unauthorized();
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database unavailable');

            const year = reviewYearFor(new Date());
            if (year === null) {
                const body: YearInReviewResponse = { dismissed: false };
                return typedJson(YearInReviewResponseSchema, body);
            }

            const userId = toUserId(user.userId);
            // Fail closed: without a boundary the titles cannot be filtered.
            const access = await buildSearchAccessContext(sql, user)
                .then(searchAccessBoundary)
                .catch(() => undefined);
            if (!access) return ApiProblem.dependencyUnavailable('Access context unavailable');

            const fingerprint = accessFingerprint(access);
            const cache = cacheManager.for(CACHE_NAMESPACES.personalStats);
            // Bump the segment whenever the review's shape or rules change, or
            // a cached review from before is served for the whole TTL.
            const cacheKey = buildVersionedCacheKey(
                'personalStats',
                'year-in-review-v2',
                ctx.surface,
                year,
                fingerprint || 'all',
            );

            let review: YearInReview | null;
            const cached = await cache.get<{ review: YearInReview | null }>(cacheKey, userId);
            if (cached) {
                review = cached.review;
            } else {
                review = await buildYearInReview(userId, year, access, ctx.surface);
                await cache
                    .set(cacheKey, { review }, undefined, userId)
                    .catch((err: unknown) =>
                        logger.warn('Year in review cache write failed', { error: String(err) }),
                    );
            }

            const body: YearInReviewResponse = {
                year,
                dismissed: await isYearInReviewDismissed(sql, user.userId, year),
                review: review ?? undefined,
            };
            return typedJson(YearInReviewResponseSchema, body);
        },
    },
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/user/series-preferences/index.ts — GET /me/series-preferences?choice=
 *
 * The user's series with one stored choice (following or muted), newest choice
 * first, keyset-paged. A series the user can no longer reach stays listed (own
 * choice, needed to undo it) but without its title: `{ title: '', available:
 * false }`, so the list never reveals a title the user may not see.
 */

import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { getDb } from '$lib/server/database/connection.js';
import { checkMediaAccessBatch } from '$lib/server/middleware/media-access.js';
import {
    InvalidSeriesPreferenceCursorError,
    listSeriesPreferences,
} from '$lib/server/services/series-preference.service.js';
import { parsePagination } from '$lib/server/utils/pagination.js';
import { SeriesPreferenceListSchema } from '$lib/schemas';

const ChoiceSchema = z.enum(['following', 'muted']);

const QuerySchema = z.object({
    choice: ChoiceSchema.describe('Which choice to list'),
    limit: z.coerce.number().int().min(1).max(100).default(50).describe('Page size, 1 to 100'),
    cursor: z.string().optional().describe('page.nextCursor of the previous page'),
});

export const def = defineEndpoint({
    auth: { kind: 'user' },
    docs: {
        GET: {
            tags: ['Watchlist'],
            summary: 'List series by stored choice',
            stability: 'beta',
            auth: 'bearer',
            query: QuerySchema,
            responses: {
                200: {
                    schema: SeriesPreferenceListSchema,
                    description: 'A page of series, newest choice first',
                },
                400: 'choice is missing or not following or muted, or the cursor is invalid',
                401: 'Authentication required',
                503: 'Database unavailable',
            },
        },
    },
    handlers: {
        GET: async (event) => {
            const user = event.locals.user;
            if (!user) return ApiProblem.unauthorized();
            const choice = ChoiceSchema.safeParse(event.url.searchParams.get('choice'));
            if (!choice.success) {
                return ApiProblem.validationFailed('choice must be following or muted', {
                    status: 400,
                });
            }
            const { limit } = parsePagination(event.url, { defaultLimit: 50, maxLimit: 100 });
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database unavailable');

            try {
                const page = await listSeriesPreferences(sql, user.userId, {
                    choice: choice.data,
                    limit,
                    cursor: event.url.searchParams.get('cursor') || undefined,
                });
                // The stored row outlives the access that created it (a library denial,
                // a lowered age limit): hide the title of what the user can no longer see.
                const accessible = await checkMediaAccessBatch(
                    sql,
                    page.items.filter((i) => i.available).map((i) => i.seriesId),
                    user,
                );
                const items = page.items.map((i) =>
                    i.available && !accessible.has(i.seriesId)
                        ? { ...i, title: '', available: false }
                        : i,
                );
                return json({ items, page: { limit, nextCursor: page.nextCursor } });
            } catch (err) {
                if (err instanceof InvalidSeriesPreferenceCursorError) {
                    return ApiProblem.validationFailed('Invalid cursor', { status: 400 });
                }
                throw err;
            }
        },
    },
});

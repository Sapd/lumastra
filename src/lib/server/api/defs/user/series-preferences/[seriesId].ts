// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/user/series-preferences/[seriesId].ts — GET/PUT /me/series-preferences/{seriesId}
 *
 * A user's choice for one series: following, muted ("Not interested") or none.
 * The path id is a canonical lowercase UUID of a `tv` row; TMDB keys are never
 * accepted. GET and PUT `following` need access to the series (404 without);
 * PUT `muted`/`none` on a series the user cannot access is the undo path and is
 * allowed only when the user already holds a flag row for it.
 * See docs/superpowers/specs/2026-12-10-series-follow-preferences-design.md §4.
 */

import { json } from '@sveltejs/kit';
import type postgres from 'postgres';
import { z } from 'zod';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { getDb } from '$lib/server/database/connection.js';
import { checkMediaAccess } from '$lib/server/middleware/media-access.js';
import {
    getSeriesPreference,
    getStoredSeriesChoice,
    setSeriesPreference,
    type SeriesPreference,
} from '$lib/server/services/series-preference.service.js';
import { SeriesPreferencePutBodySchema, SeriesPreferenceSchema } from '$lib/schemas';

const SeriesIdParamsSchema = z.object({
    seriesId: z.string().uuid().describe('Series id (lowercase canonical UUID of a TV series)'),
});

/** Canonical lowercase UUID, or null. Checked in the handler so a bad id is a 400, not mount's 422. */
function parseSeriesId(raw: string | undefined): string | null {
    if (raw === undefined || raw !== raw.toLowerCase()) return null;
    return SeriesIdParamsSchema.safeParse({ seriesId: raw }).success ? raw : null;
}

async function isTvSeries(sql: postgres.Sql, seriesId: string): Promise<boolean> {
    const rows = await sql<{ exists: boolean }[]>`
        SELECT EXISTS(
            SELECT 1 FROM media_items WHERE id = ${seriesId}::uuid AND media_type = 'tv'
        ) AS exists
    `;
    return rows[0]?.exists === true;
}

export const def = defineEndpoint({
    auth: { kind: 'user' },
    request: { body: SeriesPreferencePutBodySchema, bodyMethods: ['PUT'] },
    docs: {
        GET: {
            tags: ['Watchlist'],
            summary: "Get the user's choice for a series",
            stability: 'beta',
            auth: 'bearer',
            params: SeriesIdParamsSchema,
            responses: {
                200: {
                    schema: SeriesPreferenceSchema,
                    description: 'The stored choice and what it means for the user',
                },
                400: 'The series id is not a lowercase UUID',
                401: 'Authentication required',
                404: 'Series not found or not accessible',
                503: 'Database unavailable',
            },
        },
        PUT: {
            tags: ['Watchlist'],
            summary: "Set the user's choice for a series",
            description:
                'Following and Not interested are exclusive; none clears both. Setting the stored value again changes nothing. Not interested on a series the user cannot access (undo path) works only when the user already has a choice stored for it. Clearing a stored choice (none) also works after the series was deleted.',
            stability: 'beta',
            auth: 'bearer',
            params: SeriesIdParamsSchema,
            body: SeriesPreferencePutBodySchema,
            responses: {
                200: {
                    schema: SeriesPreferenceSchema,
                    description: 'The choice after the change',
                },
                400: 'The series id is not a lowercase UUID',
                401: 'Authentication required',
                404: 'Series not found or not accessible',
                422: 'Validation failed',
                503: 'Database unavailable',
            },
        },
    },
    handlers: {
        GET: async (event) => {
            const user = event.locals.user;
            if (!user) return ApiProblem.unauthorized();
            const seriesId = parseSeriesId(event.params.seriesId);
            if (!seriesId) return ApiProblem.validationFailed('Invalid series id', { status: 400 });
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database unavailable');

            if (!(await isTvSeries(sql, seriesId))) return ApiProblem.notFound('Series');
            if (!(await checkMediaAccess(sql, seriesId, user))) {
                return ApiProblem.notFound('Series');
            }
            return json(await getSeriesPreference(sql, user.userId, seriesId));
        },
        PUT: async (event, ctx) => {
            const user = event.locals.user;
            if (!user) return ApiProblem.unauthorized();
            const seriesId = parseSeriesId(event.params.seriesId);
            if (!seriesId) return ApiProblem.validationFailed('Invalid series id', { status: 400 });
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database unavailable');
            const { choice } = ctx.input!.body;

            // The service deletes the other flag even when it inserts nothing, so the
            // series must be a real tv row before any write, for every choice.
            if (!(await isTvSeries(sql, seriesId))) {
                // Undo on a deleted series: clearing an existing choice only deletes, so it
                // is allowed (spec §3). Every other write to a missing series stays a 404.
                if (choice === 'none') {
                    const stored = await getStoredSeriesChoice(sql, user.userId, seriesId);
                    if (stored.hasRow) {
                        await setSeriesPreference(sql, user.userId, seriesId, 'none');
                        const cleared: SeriesPreference = {
                            choice: 'none',
                            effective: 'neutral',
                            reason: 'none',
                            watchedEpisodeCount: 0,
                        };
                        return json(cleared);
                    }
                }
                return ApiProblem.notFound('Series');
            }

            if (!(await checkMediaAccess(sql, seriesId, user))) {
                if (choice === 'following') return ApiProblem.notFound('Series');
                const stored = await getStoredSeriesChoice(sql, user.userId, seriesId);
                if (!stored.hasRow) return ApiProblem.notFound('Series');
                await setSeriesPreference(sql, user.userId, seriesId, choice);
                // Reveal nothing about the title: no counts, no reason.
                const denied: SeriesPreference = {
                    choice,
                    effective: choice === 'muted' ? 'muted' : 'neutral',
                    reason: 'none',
                    watchedEpisodeCount: 0,
                };
                return json(denied);
            }
            return json(await setSeriesPreference(sql, user.userId, seriesId, choice));
        },
    },
});

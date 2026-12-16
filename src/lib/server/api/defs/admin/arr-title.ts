// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/admin/arr-title.ts
 *
 * GET /api/admin/arr-title?mediaType=movie|tv&tmdb=<id>[&tvdb=<id>]
 *
 * Admin-only, read-only: "Open in Sonarr/Radarr/Seerr" links and the
 * Sonarr/Radarr state (monitored, quality profile, file present, progress) of
 * one title, for the admin section of the title modal.
 *
 * Auth: admin (the principal's verdict; moderators are not admins).
 * Gate: FEATURE_ARR_ADMIN_TOOLS; 404 when it is off.
 * Surface: internal-only.
 */

import { z } from 'zod';
import { json } from '@sveltejs/kit';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { config } from '$lib/server/config.js';
import { localsIsAdmin } from '$lib/server/auth/locals-admin.js';
import { Logger } from '$lib/server/utils/logger.js';
import { loadArrTitleInfo } from '$lib/server/services/arr-admin-title.service.js';
import { ArrTitleResponseSchema } from '$lib/schemas/admin-arr-title.js';

const logger = Logger.for('ArrTitle');

/** Largest id both Sonarr and Radarr store (a 32-bit signed integer). */
const MAX_ID = 2147483647;

const ArrTitleQuery = z.object({
    mediaType: z.enum(['movie', 'tv']),
    tmdb: z.coerce.number().int().positive().max(MAX_ID),
    tvdb: z.coerce.number().int().positive().max(MAX_ID).optional(),
});

export const def = defineEndpoint({
    auth: { kind: 'admin' },
    visibility: 'internal',
    request: { query: ArrTitleQuery },
    handlers: {
        GET: async (event, ctx) => {
            if (!localsIsAdmin(event.locals)) return ApiProblem.forbidden();
            if (!config.FEATURE_ARR_ADMIN_TOOLS) return ApiProblem.notFound();

            const q = ctx.input!.query;
            const info = await loadArrTitleInfo({
                mediaType: q.mediaType,
                tmdbId: q.tmdb,
                tvdbId: q.tvdb,
            });
            const noStore = { headers: { 'Cache-Control': 'private, no-store' } };
            const parsed = ArrTitleResponseSchema.safeParse(info);
            if (!parsed.success) {
                // Never a 500 with detail: log it here and show the modal "unreachable".
                logger.warn('arr-title response failed validation', {
                    issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
                });
                return json(
                    {
                        links: { sonarr: null, radarr: null, seerr: null },
                        service: q.mediaType === 'movie' ? 'radarr' : 'sonarr',
                        status: 'unreachable',
                        state: null,
                    } satisfies z.infer<typeof ArrTitleResponseSchema>,
                    noStore,
                );
            }
            return json(parsed.data, noStore);
        },
    },
});

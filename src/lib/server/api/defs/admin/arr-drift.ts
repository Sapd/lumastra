// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/admin/arr-drift.ts
 *
 * GET /api/admin/arr-drift[?refresh=1]
 *
 * Admin-only, read-only: where Lumastra's library and Radarr/Sonarr disagree
 * about which titles have a file, for Admin → Library → Drift report.
 *
 * Auth: admin (the principal's verdict; moderators are not admins).
 * Gate: FEATURE_ARR_ADMIN_TOOLS; 404 when it is off.
 * Surface: internal-only.
 *
 * Each service carries its own status (ok, unreachable, rejected_key,
 * not_configured, library_error), so the endpoint answers 200 even when one
 * side failed. `refresh=1` asks for a recompute; the service rate-limits it.
 */

import { z } from 'zod';
import { json } from '@sveltejs/kit';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { config } from '$lib/server/config.js';
import { localsIsAdmin } from '$lib/server/auth/locals-admin.js';
import { loadArrDriftReport } from '$lib/server/services/arr-admin-drift.service.js';
import { Logger } from '$lib/server/utils/logger.js';
import { ArrDriftResponseSchema } from '$lib/schemas/admin-arr-drift.js';

const logger = Logger.for('ArrDrift');

const ArrDriftQuery = z.object({ refresh: z.literal('1').optional() });

export const def = defineEndpoint({
    auth: { kind: 'admin' },
    visibility: 'internal',
    request: { query: ArrDriftQuery },
    handlers: {
        GET: async (event, ctx) => {
            if (!localsIsAdmin(event.locals)) return ApiProblem.forbidden();
            if (!config.FEATURE_ARR_ADMIN_TOOLS) return ApiProblem.notFound();

            let report;
            try {
                report = await loadArrDriftReport({ force: ctx.input!.query.refresh === '1' });
            } catch (error) {
                logger.error('drift report failed', {
                    error: error instanceof Error ? error.name : 'unknown',
                });
                return ApiProblem.internalError();
            }
            const parsed = ArrDriftResponseSchema.safeParse(report);
            if (!parsed.success) {
                logger.error('drift report failed validation', {
                    issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
                });
                return ApiProblem.internalError();
            }
            return json(parsed.data, { headers: { 'Cache-Control': 'private, no-store' } });
        },
    },
});

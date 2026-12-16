// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/admin/arr-request-options.ts
 *
 * GET /api/admin/arr-requests/{id}/options
 *
 * Admin-only, read-only: the values a pending request holds today (server,
 * quality profile, root folder, seasons) and the ones Seerr offers instead.
 * Read through Seerr; Sonarr and Radarr are never called from here.
 *
 * Auth: admin (the principal's verdict; moderators are not admins).
 * Gate: FEATURE_ARR_ADMIN_TOOLS; 404 when it is off.
 * Surface: internal-only.
 */

import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { config } from '$lib/server/config.js';
import { localsIsAdmin } from '$lib/server/auth/locals-admin.js';
import { loadRequestOptions } from '$lib/server/services/arr-admin-requests.service.js';
import { ARR_REQUEST_PROBLEM, ArrRequestOptionsSchema } from '$lib/schemas/admin-arr-requests.js';

/** A plain positive integer of at most ten digits; no sign, no leading zero, no fraction. */
const OptionsParams = z.object({
    id: z
        .string()
        .regex(/^[1-9]\d{0,9}$/)
        .transform(Number),
});

export const def = defineEndpoint({
    auth: { kind: 'admin' },
    visibility: 'internal',
    request: { params: OptionsParams },
    handlers: {
        GET: async (event, ctx) => {
            if (!localsIsAdmin(event.locals)) return ApiProblem.forbidden();
            if (!config.FEATURE_ARR_ADMIN_TOOLS) return ApiProblem.notFound();

            const outcome = await loadRequestOptions(ctx.input!.params!.id);
            if (outcome.ok) {
                // Seerr's answer is normalised, but a shape surprise must not become a bare 500.
                const parsed = ArrRequestOptionsSchema.safeParse(outcome.options);
                if (!parsed.success) return ApiProblem.dependencyUnavailable('Seerr is not reachable');
                return json(parsed.data);
            }
            switch (outcome.reason) {
                case 'not_found':
                    return ApiProblem.notFound('Request not found', {
                        details: ARR_REQUEST_PROBLEM.missing,
                    });
                case 'not_pending':
                    return ApiProblem.conflict('Request is no longer waiting for a decision', {
                        details: ARR_REQUEST_PROBLEM.notPending,
                    });
                case 'unsupported':
                    return ApiProblem.conflict('Request cannot be edited here', {
                        details: ARR_REQUEST_PROBLEM.unsupported,
                    });
                default:
                    return ApiProblem.dependencyUnavailable('Seerr is not reachable');
            }
        },
    },
});

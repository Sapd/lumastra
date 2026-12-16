// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/admin/arr-requests.ts
 *
 * GET /api/admin/arr-requests
 *
 * Admin-only, read-only: the Seerr requests waiting for a decision, across all
 * users, for the admin Requests page.
 *
 * Auth: admin (the principal's verdict; moderators are not admins).
 * Gate: FEATURE_ARR_ADMIN_TOOLS; 404 when it is off.
 * Surface: internal-only.
 */

import { json } from '@sveltejs/kit';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { config } from '$lib/server/config.js';
import { localsIsAdmin } from '$lib/server/auth/locals-admin.js';
import { listPendingRequests } from '$lib/server/services/arr-admin-requests.service.js';
import { ArrPendingRequestsResponseSchema } from '$lib/schemas/admin-arr-requests.js';

export const def = defineEndpoint({
    auth: { kind: 'admin' },
    visibility: 'internal',
    handlers: {
        GET: async (event) => {
            if (!localsIsAdmin(event.locals)) return ApiProblem.forbidden();
            if (!config.FEATURE_ARR_ADMIN_TOOLS) return ApiProblem.notFound();

            const outcome = await listPendingRequests();
            if (!outcome.ok) return ApiProblem.dependencyUnavailable('Seerr is not reachable');
            return json(ArrPendingRequestsResponseSchema.parse({
                items: outcome.items,
                truncatedPending: outcome.truncatedPending,
                truncatedFailed: outcome.truncatedFailed,
                failedUnavailable: outcome.failedUnavailable,
                titlesIncomplete: outcome.titlesIncomplete,
            }),);
        },
    },
});

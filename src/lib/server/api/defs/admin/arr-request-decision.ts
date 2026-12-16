// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/admin/arr-request-decision.ts
 *
 * POST /api/admin/arr-requests/{id}/approve
 * POST /api/admin/arr-requests/{id}/decline
 *
 * Admin-only: approve or decline one pending Seerr request. A plain decline,
 * no reason. Seerr stays the source of truth; nothing is written here.
 *
 * Auth: admin (the principal's verdict; moderators are not admins).
 * Gate: FEATURE_ARR_ADMIN_TOOLS; 404 when it is off.
 * Surface: internal-only.
 * CSRF: POST is covered by the global origin guard (csrfHandle), which also
 * treats a body without a Content-Type as a form; the page sends JSON.
 */

import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { config } from '$lib/server/config.js';
import { localsIsAdmin } from '$lib/server/auth/locals-admin.js';
import { auditActor, auditLog } from '$lib/server/utils/audit-log.js';
import { decideRequest } from '$lib/server/services/arr-admin-requests.service.js';
import { ARR_REQUEST_PROBLEM, ArrRequestDecisionResponseSchema } from '$lib/schemas/admin-arr-requests.js';

/** A plain positive integer of at most ten digits; no sign, no leading zero, no fraction. */
const DecisionParams = z.object({
    id: z
        .string()
        .regex(/^[1-9]\d{0,9}$/)
        .transform(Number),
});

function decisionDef(decision: 'approve' | 'decline') {
    return defineEndpoint({
        auth: { kind: 'admin' },
        visibility: 'internal',
        request: { params: DecisionParams },
        handlers: {
            POST: async (event, ctx) => {
                if (!localsIsAdmin(event.locals)) return ApiProblem.forbidden();
                if (!config.FEATURE_ARR_ADMIN_TOOLS) return ApiProblem.notFound();

                const id = ctx.input!.params!.id;
                const result = await decideRequest(id, decision);
                // Every attempt is audited, whatever Seerr answered.
                auditLog(`seerr.request.${decision}`, `seerr-request:${id}`, auditActor(event), {
                    requestId: id,
                    decision,
                    outcome: result.success ? 'ok' : result.reason,
                    userId: event.locals.user?.userId,
                    username: event.locals.user?.username,
                    authMethod: event.locals.authMethod ?? 'unknown',
                });
                if (result.success) {
                    return json(
                        ArrRequestDecisionResponseSchema.parse({
                            id,
                            status: decision === 'approve' ? 'approved' : 'declined',
                        }),
                    );
                }
                switch (result.reason) {
                    case 'not_found':
                        return ApiProblem.notFound('Request not found', {
                            details: ARR_REQUEST_PROBLEM.missing,
                        });
                    case 'not_pending':
                        return ApiProblem.conflict('Request is no longer waiting for a decision', {
                            details: ARR_REQUEST_PROBLEM.notPending,
                        });
                    case 'unauthorized':
                        return ApiProblem.badGateway('Seerr rejected the configured API key', {
                            details: ARR_REQUEST_PROBLEM.keyRejected,
                        });
                    case 'unavailable':
                        return ApiProblem.dependencyUnavailable('Seerr is not reachable');
                    default:
                        return ApiProblem.badGateway('Seerr refused the change');
                }
            },
        },
    });
}

export const approveDef = decisionDef('approve');
export const declineDef = decisionDef('decline');

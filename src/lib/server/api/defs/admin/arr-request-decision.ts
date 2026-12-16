// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/admin/arr-request-decision.ts
 *
 * POST /api/admin/arr-requests/{id}/approve
 * POST /api/admin/arr-requests/{id}/decline
 * POST /api/admin/arr-requests/{id}/retry
 *
 * Admin-only: approve or decline one pending Seerr request, or retry one that
 * Seerr marks as failed. A plain decline, no reason. Approve may carry options
 * (seasons, server, quality profile, root folder) that Seerr must offer; a value
 * it does not offer is refused with 422 before Seerr changes anything. Seerr
 * stays the source of truth; nothing is written here.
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
import {
    approveRequestWithOptions,
    decideRequest,
} from '$lib/server/services/arr-admin-requests.service.js';
import {
    ARR_REQUEST_PROBLEM,
    ArrApproveOptionsSchema,
    ArrRequestDecisionResponseSchema,
    type ArrApproveOptions,
} from '$lib/schemas/admin-arr-requests.js';

/** A plain positive integer of at most ten digits; no sign, no leading zero, no fraction. */
const DecisionParams = z.object({
    id: z
        .string()
        .regex(/^[1-9]\d{0,9}$/)
        .transform(Number),
});

const RESULT_STATUS = { approve: 'approved', decline: 'declined', retry: 'retried' } as const;

function decisionDef(decision: 'approve' | 'decline' | 'retry') {
    return defineEndpoint({
        auth: { kind: 'admin' },
        visibility: 'internal',
        request:
            decision === 'approve'
                ? { params: DecisionParams, body: ArrApproveOptionsSchema.optional() }
                : { params: DecisionParams },
        handlers: {
            POST: async (event, ctx) => {
                if (!localsIsAdmin(event.locals)) return ApiProblem.forbidden();
                if (!config.FEATURE_ARR_ADMIN_TOOLS) return ApiProblem.notFound();

                const id = ctx.input!.params!.id;
                // The options of an approve, only the ones sent; none is a plain approve.
                const chosen: ArrApproveOptions = {};
                if (decision === 'approve') {
                    const body = ctx.input!.body as ArrApproveOptions | undefined;
                    if (body?.seasons !== undefined) chosen.seasons = body.seasons;
                    if (body?.serverId !== undefined) chosen.serverId = body.serverId;
                    if (body?.profileId !== undefined) chosen.profileId = body.profileId;
                    if (body?.rootFolder !== undefined) chosen.rootFolder = body.rootFolder;
                }
                const hasOptions = Object.keys(chosen).length > 0;
                const audit = (outcome: string, extra: Record<string, unknown> = {}) =>
                    // Every attempt is audited, whatever Seerr answered.
                    auditLog(`seerr.request.${decision}`, `seerr-request:${id}`, auditActor(event), {
                        requestId: id,
                        decision,
                        ...(hasOptions ? { options: chosen } : {}),
                        ...extra,
                        outcome,
                        userId: event.locals.user?.userId,
                        username: event.locals.user?.username,
                        authMethod: event.locals.authMethod ?? 'unknown',
                    });
                let result: Awaited<ReturnType<typeof approveRequestWithOptions>>;
                try {
                    result = hasOptions
                        ? await approveRequestWithOptions(id, chosen)
                        : await decideRequest(id, decision);
                } catch (error) {
                    audit('error');
                    throw error;
                }
                const applied = (result as { applied?: ArrApproveOptions | null }).applied;
                const optionsApplied = 'optionsApplied' in result && result.optionsApplied === true;
                audit(result.success ? 'ok' : result.reason, {
                    ...(hasOptions ? { applied: applied ?? null } : {}),
                    // The options were saved but the approve after them did not go through.
                    ...(optionsApplied ? { optionsApplied: true } : {}),
                });
                if (result.success) {
                    return json(
                        ArrRequestDecisionResponseSchema.parse({
                            id,
                            status: RESULT_STATUS[decision],
                        }),
                    );
                }
                // After saved options the page must reload them, whatever else went wrong.
                const saved = optionsApplied ? ARR_REQUEST_PROBLEM.optionsSaved : undefined;
                switch (result.reason) {
                    case 'not_found':
                        return ApiProblem.notFound('Request not found', {
                            details: ARR_REQUEST_PROBLEM.missing,
                        });
                    case 'not_pending':
                        return ApiProblem.conflict('Request is no longer waiting for a decision', {
                            details: saved ?? ARR_REQUEST_PROBLEM.notPending,
                        });
                    case 'not_failed':
                        return ApiProblem.conflict('Request is no longer marked as failed', {
                            details: ARR_REQUEST_PROBLEM.notFailed,
                        });
                    case 'unsupported':
                        return ApiProblem.conflict('Request cannot be edited here', {
                            details: ARR_REQUEST_PROBLEM.unsupported,
                        });
                    case 'invalid_option':
                        return ApiProblem.validationFailed([
                            {
                                field: result.field,
                                message: optionsApplied
                                    ? 'Seerr could not keep every chosen season and saved the rest'
                                    : result.field === 'seasons'
                                      ? 'Pick at least one season Seerr offers for the request'
                                      : 'Seerr does not offer this option for the request',
                            },
                        ]);
                    case 'unauthorized':
                        return ApiProblem.badGateway('Seerr rejected the configured API key', {
                            details: saved ?? ARR_REQUEST_PROBLEM.keyRejected,
                        });
                    case 'unavailable':
                        return ApiProblem.dependencyUnavailable('Seerr is not reachable', {
                            ...(saved ? { details: saved } : {}),
                        });
                    default:
                        return ApiProblem.badGateway('Seerr refused the change', {
                            ...(saved ? { details: saved } : {}),
                        });
                }
            },
        },
    });
}

export const approveDef = decisionDef('approve');
export const declineDef = decisionDef('decline');
export const retryDef = decisionDef('retry');

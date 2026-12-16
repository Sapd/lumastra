// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The gate in front of every pending assistant action, shared by the confirm
 * and cancel endpoints.
 *
 * Order matters: who is asking, how they authenticated, whether they may use
 * the assistant at all, whether the operator allows assistant writes, and
 * only then anything that touches the action store.
 *
 * - Only an interactive browser session may confirm. A personal access token
 *   or service token is automation: accepting one here would let a script
 *   click "confirm" for the user, which is exactly what the card exists to
 *   prevent. (Cross-site requests are refused earlier, by `middleware/csrf.ts`,
 *   like every other mutating route.)
 * - Age-restricted profiles do not get the assistant, so they cannot confirm.
 * - With `FEATURE_ASSISTANT_WRITES` off the route answers 404: an action
 *   proposed while it was on can no longer run.
 *
 * @module server/assistant/action-gate
 */

import type { RequestEvent } from '@sveltejs/kit';
import { config, features } from '$lib/server/config';
import { isCoordinationValkeyReady } from '$lib/server/cache/valkey.js';
import { getDb } from '$lib/server/database';
import { checkRateLimit } from '$lib/server/middleware/valkey-rate-limit.js';
import type { UserContext } from '$lib/server/types.js';
import { ApiResponses } from '$lib/server/utils/api-responses';
import type postgres from 'postgres';

const INTERACTIVE_AUTH_METHODS: ReadonlySet<string> = new Set(['forward_auth', 'session', 'oidc']);
const CONFIRMS_PER_MINUTE = 20;

export type ActionGate =
    { ok: true; user: UserContext; sql: postgres.Sql } | { ok: false; response: Response };

export async function gatePendingActionRequest(event: RequestEvent): Promise<ActionGate> {
    const { locals } = event;
    const user = locals.user;
    if (!user?.username || !user.userId) {
        return { ok: false, response: ApiResponses.unauthorized('Authentication required') };
    }
    if (!locals.authMethod || !INTERACTIVE_AUTH_METHODS.has(locals.authMethod)) {
        return {
            ok: false,
            response: ApiResponses.forbidden('Confirming an action needs an interactive session'),
        };
    }
    if (user.isAgeRestricted) {
        return {
            ok: false,
            response: ApiResponses.forbidden(
                'The assistant is not available for age-restricted profiles',
            ),
        };
    }
    if (!features.aiAssistant || !config.FEATURE_ASSISTANT_WRITES) {
        return { ok: false, response: ApiResponses.notFound('Action') };
    }
    const limit = await checkRateLimit(`assistant-action:${user.userId}`, CONFIRMS_PER_MINUTE, 60);
    if (!limit.allowed) {
        return {
            ok: false,
            response: ApiResponses.rateLimited(limit.resetAt * 1000, '/api/assistant/actions'),
        };
    }
    const sql = getDb();
    if (!sql || !isCoordinationValkeyReady()) {
        return { ok: false, response: ApiResponses.serviceUnavailable('Assistant actions') };
    }
    return { ok: true, user, sql };
}

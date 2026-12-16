// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * POST /api/assistant/actions/{id}/confirm
 *
 * The ONLY place a pending assistant action runs. The assistant proposes; the
 * user's click on the card lands here with their session. Nothing the model
 * writes reaches this route, and no tool calls it.
 *
 * The action is consumed before it is executed (read-and-delete in one
 * command), so two concurrent clicks, or a click on two tabs, run it once.
 * A consumed action whose execution fails is gone: the answer says so and the
 * user asks again, which is the safe direction for a request or a remote
 * play command.
 */

// authz: user — gatePendingActionRequest (action-gate.ts) decides: a signed-in user on an
// interactive session, not age-restricted, assistant writes enabled; the action itself is
// bound to that user's id in the store.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { executePendingAction } from '$lib/server/assistant/action-executors.js';
import { gatePendingActionRequest } from '$lib/server/assistant/action-gate.js';
import { consumePendingAction } from '$lib/server/assistant/pending-actions.js';
import { withErrorHandler } from '$lib/server/middleware/error-handler';
import { ApiResponses } from '$lib/server/utils/api-responses';
import { Logger } from '$lib/server/utils/logger';

const logger = Logger.for('AssistantActions');

export const POST: RequestHandler = withErrorHandler(async (event) => {
    const gate = await gatePendingActionRequest(event);
    if (!gate.ok) return gate.response;

    // Unknown, expired, already used and "someone else's" all answer the same.
    const action = await consumePendingAction(String(gate.user.userId), event.params.id);
    if (!action) return ApiResponses.notFound('Action');

    const outcome = await executePendingAction(action, {
        user: gate.user,
        sql: gate.sql,
        event,
    });
    logger.info('Assistant action confirmed', {
        kind: action.kind,
        ok: outcome.ok,
        code: outcome.code,
    });
    return json(outcome, { headers: { 'Cache-Control': 'no-store' } });
});

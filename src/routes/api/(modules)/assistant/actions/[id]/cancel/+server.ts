// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * POST /api/assistant/actions/{id}/cancel
 *
 * Drop a pending assistant action the user decided against. Same gate as
 * confirm; answers 200 whether or not the action still existed, so a card can
 * always be dismissed.
 */

// authz: user — gatePendingActionRequest (action-gate.ts) decides: a signed-in user on an
// interactive session, not age-restricted, assistant writes enabled; the action itself is
// bound to that user's id in the store.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { gatePendingActionRequest } from '$lib/server/assistant/action-gate.js';
import { cancelPendingAction } from '$lib/server/assistant/pending-actions.js';
import { withErrorHandler } from '$lib/server/middleware/error-handler';

export const POST: RequestHandler = withErrorHandler(async (event) => {
    const gate = await gatePendingActionRequest(event);
    if (!gate.ok) return gate.response;
    const cancelled = await cancelPendingAction(String(gate.user.userId), event.params.id);
    return json({ cancelled }, { headers: { 'Cache-Control': 'no-store' } });
});

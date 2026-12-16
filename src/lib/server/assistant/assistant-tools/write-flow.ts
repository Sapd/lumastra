// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Shared steps of the write-class tools: resolve the titles the model named,
 * and turn an intended change into a pending action the user confirms.
 *
 * @module server/assistant/assistant-tools/write-flow
 */

import type {
    AssistantActionDisplay,
    AssistantUiBlock,
    PendingActionKind,
} from '../../../schemas/assistant-ui.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import type { WriteTarget } from '../assistant-writes.js';
import { proposePendingAction } from '../pending-actions.js';
import {
    resolveTitleForWrite,
    type AmbiguousCandidate,
    type ResolveTitleArgs,
} from './resolve-title.js';
import { refuseFailed } from './write-result.js';
import type { AssistantToolContext, AssistantToolExecuteResult } from './types.js';

/** More resolved titles than this in one call always need the user's confirmation. */
export const DIRECT_ITEMS_MAX = 5;

/** Appended to every proposal so the model does not report it as done. */
export const PROPOSAL_NOTE =
    'NOTHING has happened yet. The user now sees a card with a confirm button; only their click runs it. Do not say it was done, and do not ask them to type "yes". Tell them briefly to confirm on the card.';

export interface UnresolvedItem {
    title: string;
    reason: 'not_found' | 'ambiguous';
    candidates?: AmbiguousCandidate[];
}

export interface ResolvedItems {
    rows: AssistantMovieRow[];
    unresolved: UnresolvedItem[];
}

/** Resolve every named title through the access-scoped lookup. */
export async function resolveItems(
    ctx: AssistantToolContext,
    items: readonly ResolveTitleArgs[],
): Promise<ResolvedItems> {
    const rows: AssistantMovieRow[] = [];
    const unresolved: UnresolvedItem[] = [];
    const seen = new Set<string>();
    for (const item of items) {
        const resolved = await resolveTitleForWrite(ctx, item);
        if (resolved.kind === 'match') {
            if (!seen.has(resolved.row.media_id)) {
                seen.add(resolved.row.media_id);
                rows.push(resolved.row);
            }
        } else if (resolved.kind === 'ambiguous') {
            unresolved.push({
                title: item.title,
                reason: 'ambiguous',
                candidates: resolved.candidates,
            });
        } else {
            unresolved.push({ title: item.title, reason: 'not_found' });
        }
    }
    return { rows, unresolved };
}

export function toWriteTarget(row: AssistantMovieRow): WriteTarget {
    return {
        mediaId: row.media_id,
        mediaType: row.media_type === 'tv' ? 'tv' : 'movie',
        title: row.title,
    };
}

/** What to tell the model about titles that could not be resolved. */
export function unresolvedNote(unresolved: readonly UnresolvedItem[]): Record<string, unknown> {
    if (unresolved.length === 0) return {};
    return {
        unresolved,
        unresolvedNote:
            'These titles were NOT included. "not_found": tell the user it could not be found. "ambiguous": name the candidates and ask which one they mean; do not pick one yourself.',
    };
}

/**
 * Store a pending action and return the tool result that announces it. When
 * it cannot be stored the result is a plain failure: nothing happened and
 * nothing is waiting.
 */
export async function proposeAction(
    ctx: AssistantToolContext,
    proposal: {
        kind: PendingActionKind;
        payload: unknown;
        summary: string;
        display: AssistantActionDisplay;
        nothingHappened: string;
        extra?: Record<string, unknown>;
    },
): Promise<AssistantToolExecuteResult> {
    const action = await proposePendingAction(
        ctx.user.userId,
        proposal.kind,
        proposal.payload,
        proposal.summary,
    );
    if (!action) return refuseFailed(proposal.nothingHappened);
    const block: AssistantUiBlock = {
        type: 'pending_action',
        id: action.id,
        kind: action.kind,
        summary: action.summary,
        display: proposal.display,
        expiresAt: action.expiresAt,
    };
    return {
        summaryForModel: JSON.stringify({
            ok: false,
            reason: 'awaiting_user_confirmation',
            pending_action_id: action.id,
            summary: action.summary,
            ...proposal.extra,
            note: `${proposal.nothingHappened} ${PROPOSAL_NOTE}`,
        }),
        ui: [block],
    };
}

/**
 * Offer Undo for a change that was just made: a pending action for the
 * inverse. Best effort; without it the change simply has no Undo button.
 */
export async function proposeUndo(
    ctx: AssistantToolContext,
    kind: PendingActionKind,
    payload: unknown,
    summary: string,
): Promise<{ undoActionId?: string; undoExpiresAt?: number }> {
    const action = await proposePendingAction(ctx.user.userId, kind, payload, summary);
    return action ? { undoActionId: action.id, undoExpiresAt: action.expiresAt } : {};
}

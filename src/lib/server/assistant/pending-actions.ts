// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Pending assistant actions: the confirmation model for every write the
 * assistant may not make on its own.
 *
 * A tool that wants a consequential change does not make it. It stores what
 * it WOULD do here and returns the id; the UI renders a card, and only the
 * user's click on that card (`POST /api/assistant/actions/{id}/confirm`, with
 * their session) executes it. Nothing the model writes can confirm an action:
 * there is no tool that consumes one.
 *
 * This replaces the two-turn gate `create_request` used to have, where the
 * model called the tool a second time with `confirmed: true`. That gate had to
 * tell "the user said yes in a later turn" from "the model confirmed itself";
 * here the model is not part of the confirmation at all.
 *
 * Properties, all enforced below:
 * - bound to the proposing user (the user id is part of the key);
 * - single use (read-and-delete in one command);
 * - expires after five minutes;
 * - fails closed: without the coordination Valkey nothing can be proposed or
 *   confirmed.
 *
 * @module server/assistant/pending-actions
 */

import { randomUUID } from 'node:crypto';
import {
    cacheDel,
    cacheGet,
    getDel,
    isCoordinationValkeyReady,
    setEx,
} from '$lib/server/cache/valkey.js';
import { PENDING_ACTION_KINDS, type PendingActionKind } from '$lib/schemas/assistant-ui.js';
import { untrustedInline } from './assistant-tools/untrusted-text.js';

export type { PendingActionKind };

export const PENDING_ACTION_TTL_SECONDS = 300;
const SUMMARY_MAX_CHARS = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PendingAction<P = unknown> {
    id: string;
    userId: string;
    kind: PendingActionKind;
    payload: P;
    /** One line shown on the confirmation card. */
    summary: string;
    createdAt: number;
    expiresAt: number;
}

// `assistant-confirm:` is a coordination-key prefix (valkey.ts): these records
// must not be evicted like cache entries, and must be visible to every replica.
function actionKey(userId: string, id: string): string {
    return `assistant-confirm:action:${userId}:${id}`;
}

function parseStored(raw: string | null, userId: string, id: string): PendingAction | null {
    if (!raw) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    const action = parsed as Partial<PendingAction> | null;
    if (!action || typeof action !== 'object') return null;
    if (action.id !== id || action.userId !== userId) return null;
    if (!PENDING_ACTION_KINDS.includes(action.kind as PendingActionKind)) return null;
    if (typeof action.expiresAt !== 'number' || action.expiresAt <= Date.now()) return null;
    return action as PendingAction;
}

/**
 * Store an action for the user to confirm. Null when it cannot be stored, in
 * which case the caller must report that nothing happened.
 */
export async function proposePendingAction(
    userId: string,
    kind: PendingActionKind,
    payload: unknown,
    summary: string,
): Promise<PendingAction | null> {
    if (!userId || !isCoordinationValkeyReady()) return null;
    const now = Date.now();
    const action: PendingAction = {
        id: randomUUID(),
        userId,
        kind,
        payload,
        summary: untrustedInline(summary, SUMMARY_MAX_CHARS),
        createdAt: now,
        expiresAt: now + PENDING_ACTION_TTL_SECONDS * 1000,
    };
    const stored = await setEx(
        actionKey(userId, action.id),
        PENDING_ACTION_TTL_SECONDS,
        JSON.stringify(action),
    );
    return stored ? action : null;
}

/**
 * Take the action out of the store: at most one caller ever gets it. Null
 * when it does not exist for THIS user, was already taken, or has expired.
 */
export async function consumePendingAction(
    userId: string,
    id: string,
): Promise<PendingAction | null> {
    if (!userId || !UUID_RE.test(id) || !isCoordinationValkeyReady()) return null;
    return parseStored(await getDel(actionKey(userId, id)), userId, id);
}

/** Read without consuming (the card's "still valid?" check). */
export async function peekPendingAction(userId: string, id: string): Promise<PendingAction | null> {
    if (!userId || !UUID_RE.test(id) || !isCoordinationValkeyReady()) return null;
    return parseStored(await cacheGet(actionKey(userId, id)), userId, id);
}

/** Drop the action. True when there was one. */
export async function cancelPendingAction(userId: string, id: string): Promise<boolean> {
    if (!userId || !UUID_RE.test(id) || !isCoordinationValkeyReady()) return false;
    return (await cacheDel(actionKey(userId, id))) > 0;
}

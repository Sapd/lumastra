// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Every open of the modal starts a fresh conversation: it opens empty instead
 * of showing the last talk (and sending it to the model as context). Nothing
 * is deleted: for a day the earlier conversation can be brought back with one
 * click ("Continue earlier conversation").
 */
/** The earlier conversation can be brought back for this long after its last message. */
export const RESUMABLE_FOR_MS = 24 * 60 * 60 * 1000;

export type GapDecision = 'continue' | 'fresh-resumable' | 'fresh';

/** The time of the newest message, or null for none (or no valid dates). */
export function lastMessageAt(messages: ReadonlyArray<{ timestamp?: Date }>): number | null {
    let last: number | null = null;
    for (const message of messages) {
        const at = message.timestamp?.getTime();
        if (at === undefined || Number.isNaN(at)) continue;
        if (last === null || at > last) last = at;
    }
    return last;
}

export function gapDecision(lastAt: number | null, now: number): GapDecision {
    if (lastAt === null) return 'continue';
    return now - lastAt < RESUMABLE_FOR_MS ? 'fresh-resumable' : 'fresh';
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How much the assistant reads with every question (`ASSISTANT_CONTEXT_SIZE`).
 *
 * "compact" is the default and keeps a question cheap where tokens cost
 * money. "large" is for a free or self-hosted model with a big context window:
 * more taste data (fewer watched titles recommended again), longer follow-ups
 * in the homepage box, more candidates per tool call, and the rules that were
 * cut to keep the compact prompt short.
 *
 * Every value here is resent with each model round. The system prompt part
 * (`extraRules`) is static per setting, so the provider's prompt cache still
 * serves it.
 */

export type AssistantContextSize = 'compact' | 'large';

export interface AssistantContextLimits {
    /** Recently watched titles in the taste block. */
    readonly recentWatched: number;
    /** Recent ratings in the taste block. */
    readonly ratings: number;
    /** Earlier turns the homepage box sends with a follow-up. */
    readonly boxHistoryTurns: number;
    /** Lower bound for results per tool call (ASSISTANT_MAX_TOOL_RESULTS still wins when higher). */
    readonly minToolResults: number;
    /** Rules appended to the tool-path system prompt. */
    readonly extraRules: string;
}

const LARGE_RULES = `
- German, examples of the tone: "Läuft heute um 20:15 auf Orb Sport." / "Die Serie haben wir nicht. Soll ich sie anfragen?"
- "New episodes of X" or "is there a new season of X" (ONE named series): series_progress. "New episodes of my series": check_availability upcoming + onlyMyShows once, never per series.
- One sentence per title you name. Prefer titles the user has not watched (the watched list in <context> is not complete; tool results carry "watched").
- exactNameMatch: false means the named title is NOT in the library: say so, never swap in a similar one, offer a request if the result allows it.`;

export const ASSISTANT_CONTEXT_LIMITS: Readonly<
    Record<AssistantContextSize, AssistantContextLimits>
> = {
    compact: {
        recentWatched: 12,
        ratings: 15,
        boxHistoryTurns: 6,
        minToolResults: 0,
        extraRules: '',
    },
    large: {
        recentWatched: 50,
        ratings: 50,
        boxHistoryTurns: 12,
        minToolResults: 40,
        extraRules: LARGE_RULES,
    },
};

export function assistantContextLimits(size: AssistantContextSize): AssistantContextLimits {
    return ASSISTANT_CONTEXT_LIMITS[size] ?? ASSISTANT_CONTEXT_LIMITS.compact;
}

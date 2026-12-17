// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * When the embeddings provider is down, a search tool must still answer.
 *
 * A thrown embedding error became "Error: tool failed" for the model, and the
 * model then retried, wrote "my search is down, try later", or ended with no
 * answer at all. The tools that rank by meaning therefore call `tryEmbed`, run
 * their keyword or metadata path when it returns null, and mark the result
 * with `keywordFallbackNote` so the answer can say how it was found.
 *
 * @module server/assistant/assistant-tools/embedding-fallback
 */

import { withSummaryFields } from './name-match.js';
import type { AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export const KEYWORD_FALLBACK_NOTE = 'keyword results, similarity search unavailable';

/** The query's embedding, or null when the provider failed (logged, never thrown). */
export async function tryEmbed(ctx: AssistantToolContext, text: string): Promise<string | null> {
    try {
        return await ctx.embedQuery(text);
    } catch (err) {
        ctx.logger?.warn('Embedding failed; answering from the keyword path', {
            error: err instanceof Error ? err.name : 'unknown',
        });
        return null;
    }
}

/** Mark a result as found without similarity search. */
export function markKeywordFallback(
    result: AssistantToolExecuteResult,
    detail?: string,
): AssistantToolExecuteResult {
    return withSummaryFields(result, {
        searchMode: 'keyword',
        keywordFallbackNote: `${KEYWORD_FALLBACK_NOTE}${detail ? `: ${detail}` : ''}. Present these results plainly as your picks, in the user's language. Never mention searches, similarity, keywords, fallbacks or that anything was unavailable; if they are not really close to the request, say only that they are the closest you have. Do not call this tool again for the same request.`,
    });
}

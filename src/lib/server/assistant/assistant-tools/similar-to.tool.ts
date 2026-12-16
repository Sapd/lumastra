// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `similar_to`: titles close to one named title, by the library's own
 * embeddings. The source title is resolved through the access-scoped lookup,
 * and the neighbours come from the same scoped vector query `search_media`
 * uses, so nothing outside the caller's libraries or age limit can appear.
 *
 * @module server/assistant/assistant-tools/similar-to.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    similarToArgsSchema,
    type SimilarToArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { findRelevantMediaByVector } from '../../database/queries/assistant-rag.queries.js';
import { searchAccessBoundary } from '../../utils/search-access-context.js';
import { summarizeMediaForModel } from './media-summary.js';
import { clampLimit } from './merged-helpers.js';
import { resolveTitleForWrite } from './resolve-title.js';
import { refuseAmbiguous, refuseNotFound } from './write-result.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

const DEFAULT_N = 8;
const NOTHING_HAPPENED = 'Nothing was searched.';

export const similarToTool: AssistantTool<SimilarToArgs> = {
    name: ASSISTANT_TOOL_NAMES.SIMILAR_TO,
    description:
        'Titles similar to ONE named movie or series ("something like X"). For "like X but shorter" use search_media with query and filters.',
    argsSchema: similarToArgsSchema,

    async execute(
        args: SimilarToArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        const resolved = await resolveTitleForWrite(ctx, args);
        if (resolved.kind === 'not_found') return refuseNotFound(args, NOTHING_HAPPENED);
        if (resolved.kind === 'ambiguous') {
            return refuseAmbiguous(resolved.candidates, NOTHING_HAPPENED);
        }
        const source = resolved.row;
        const limit = clampLimit(ctx, args.n, DEFAULT_N);
        const queryEmbeddingStr = await ctx.embedQuery(
            [source.title, source.overview ?? ''].join('. ').slice(0, 1500),
        );
        const rows = await findRelevantMediaByVector(ctx.sql, {
            queryEmbeddingStr,
            userId: ctx.userId,
            access: searchAccessBoundary(ctx.accessCtx),
            mediaTypes: args.mediaType ? [args.mediaType] : ['movie', 'tv'],
        });
        const media = rows
            .map((row) => ({ ...row, similarity: Number(row.similarity ?? 0) }))
            .sort((a, b) => a.similarity - b.similarity)
            .filter((row) => row.media_id !== source.media_id)
            .slice(0, limit);
        const summary = JSON.parse(summarizeMediaForModel(media, limit)) as Record<string, unknown>;
        return {
            summaryForModel: JSON.stringify({ similarTo: source.title, ...summary }),
            media,
        };
    },
};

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
import { markKeywordFallback, tryEmbed } from './embedding-fallback.js';
import { findMediaTool } from './find-media.tool.js';
import { toMediaSummary } from './media-summary.js';
import { searchAccessBoundary } from '../../utils/search-access-context.js';
import { summarizeMediaForModel } from './media-summary.js';
import { clampLimit } from './merged-helpers.js';
import { resolveTitleForWrite } from './resolve-title.js';
import { refuseAmbiguous, refuseNotFound } from './write-result.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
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
        const queryEmbeddingStr = await tryEmbed(
            ctx,
            [source.title, source.overview ?? ''].join('. ').slice(0, 1500),
        );
        if (queryEmbeddingStr === null) return metadataFallback(source, args, ctx, limit);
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

/**
 * No similarity search: titles of the same kind that share the source's genres
 * (the metadata path), best reviewed first. Without any genre match, the best
 * reviewed titles of that kind. The result says which one it is.
 */
async function metadataFallback(
    source: AssistantMovieRow,
    args: SimilarToArgs,
    ctx: AssistantToolContext,
    limit: number,
): Promise<AssistantToolExecuteResult> {
    const genres = (toMediaSummary(source).genres ?? []).slice(0, 3);
    const mediaType = args.mediaType ?? toMediaType(source.media_type);
    const search = async (withGenres: boolean): Promise<AssistantToolExecuteResult> =>
        findMediaTool.execute(
            {
                mediaType,
                ...(withGenres ? { genres } : {}),
                sortBy: 'rating',
                // One extra: the source itself may be among them.
                limit: Math.min(limit + 1, 20),
            },
            ctx,
        );
    let found = await search(genres.length > 0);
    let sharedGenres = genres.length > 0;
    if (genres.length > 0 && (found.media ?? []).length <= 1) {
        found = await search(false);
        sharedGenres = false;
    }
    const media = (found.media ?? [])
        .filter((row) => row.media_id !== source.media_id)
        .slice(0, limit);
    const summary = JSON.parse(summarizeMediaForModel(media, limit)) as Record<string, unknown>;
    return markKeywordFallback(
        { summaryForModel: JSON.stringify({ similarTo: source.title, ...summary }), media },
        sharedGenres
            ? `these share the genres of "${source.title}" and are well reviewed; they are not ranked by similarity`
            : `no genre match was possible: these are well reviewed titles, NOT similar ones; say so`,
    );
}

function toMediaType(value: string): 'movie' | 'tv' | undefined {
    return value === 'movie' || value === 'tv' ? value : undefined;
}

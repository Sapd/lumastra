// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `get_recommendations` tool — taste-aware picks for open-ended requests
 * ("what should I watch", "surprise me"). Seeds a vector search from the
 * user's own high ratings (so it needs no query from the user), excludes
 * titles they've already rated, and — like all card tools — is access-scoped
 * and ghost-excluded. An optional mood steers the vibe; cold-start (no
 * ratings) falls back to broadly acclaimed picks.
 *
 * @module server/assistant/assistant-tools/get-recommendations.tool
 */

import {
    getRecommendationsArgsSchema,
    ASSISTANT_BACKEND_NAMES,
    type GetRecommendationsArgs,
} from '../../../schemas/assistant-tools.js';
import {
    findRelevantMediaByVector,
    type AssistantMovieRow,
} from '../../database/queries/assistant-rag.queries.js';
import { getUserRatingsFullMetadata } from '../../database/queries/user-ratings.queries.js';
import { searchAccessBoundary } from '../../utils/search-access-context.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';
import { summarizeMediaForModel } from './media-summary.js';
import { markKeywordFallback, tryEmbed } from './embedding-fallback.js';
import { findMediaTool } from './find-media.tool.js';

const DEFAULT_LIMIT = 8;
const LIKED_RATING_MIN = 7;

export const getRecommendationsTool: AssistantTool<GetRecommendationsArgs> = {
    name: ASSISTANT_BACKEND_NAMES.GET_RECOMMENDATIONS,
    description:
        'Personal picks for an open request ("what should I watch", "surprise me", a mood) when no title or theme was named. Unwatched titles by default.',
    argsSchema: getRecommendationsArgsSchema,

    async execute(
        args: GetRecommendationsArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        const limit = args.limit ?? DEFAULT_LIMIT;
        const mediaTypes = args.mediaType ? [args.mediaType] : ['movie', 'tv'];

        // Taste signal: the user's own highly-rated titles (access-scoped).
        const liked = await getUserRatingsFullMetadata.all(ctx.sql, {
            userId: ctx.userId,
            ratingMin: LIKED_RATING_MIN,
            limit: 20,
            access: searchAccessBoundary(ctx.accessCtx),
        });
        const likedTitles = liked.map((l) => l.title).filter((t): t is string => Boolean(t));

        const seed = args.mood
            ? likedTitles.length > 0
                ? `${args.mood} — similar in taste to ${likedTitles.slice(0, 4).join(', ')}`
                : args.mood
            : likedTitles.length > 0
              ? `movies and shows similar to ${likedTitles.slice(0, 5).join(', ')}`
              : 'critically acclaimed, popular, highly rated';

        const queryEmbeddingStr = await tryEmbed(ctx, seed);
        if (queryEmbeddingStr === null) {
            // No similarity search: the metadata path, well reviewed titles the
            // user has not watched (or any, for a rewatch), minus what they rated.
            const ratedByTitle = new Set(liked.map((l) => `${l.primary_ext_id}:${l.media_type}`));
            const found = await findMediaTool.execute(
                {
                    ...(args.mediaType ? { mediaType: args.mediaType } : {}),
                    ...(args.includeWatched ? {} : { watched: false }),
                    sortBy: 'rating',
                    limit: Math.min(limit + ratedByTitle.size, 20),
                },
                ctx,
            );
            const picked = (found.media ?? [])
                .filter((r) => !ratedByTitle.has(`${r.primary_ext_id}:${r.media_type}`))
                .slice(0, limit);
            return markKeywordFallback(
                { summaryForModel: summarizeMediaForModel(picked, limit), media: picked },
                args.mood
                    ? `the mood "${args.mood}" could not be used: these are the best reviewed titles, not matched to it`
                    : 'these are the best reviewed unwatched titles, not matched to the user taste',
            );
        }
        const rows = await findRelevantMediaByVector(ctx.sql, {
            queryEmbeddingStr,
            userId: ctx.userId,
            access: searchAccessBoundary(ctx.accessCtx),
            mediaTypes,
            // Default: don't recommend titles the user has already watched.
            // Only include them when the user explicitly asked for rewatches.
            excludeWatched: !args.includeWatched,
        });

        // Don't recommend something they've already rated.
        const ratedKeys = new Set(liked.map((l) => `${l.primary_ext_id}:${l.media_type}`));

        const media: AssistantMovieRow[] = rows
            .map((r) => ({ ...r, similarity: Number(r.similarity ?? 0) }))
            .sort((a, b) => a.similarity - b.similarity)
            .filter((r) => !ratedKeys.has(`${r.primary_ext_id}:${r.media_type}`))
            .slice(0, limit);

        ctx.logger?.debug('get_recommendations executed', {
            mood: args.mood ?? 'taste-only',
            tasteSeeds: likedTitles.length,
            returned: media.length,
        });

        return {
            summaryForModel: summarizeMediaForModel(media, limit),
            media,
        };
    },
};

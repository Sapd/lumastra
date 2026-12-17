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
import { getRecentWatchedWithTitles } from '../../database/queries/user-watch-history.queries.js';
import { searchAccessBoundary } from '../../utils/search-access-context.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';
import { summarizeMediaForModel } from './media-summary.js';
import { markKeywordFallback, tryEmbed } from './embedding-fallback.js';
import { findMediaTool } from './find-media.tool.js';
import { loadPersonalNextUp, type PersonalNextUp } from './personal-next-up.js';

const DEFAULT_LIMIT = 8;
const LIKED_RATING_MIN = 7;
const WATCHED_SEED_LIMIT = 8;

const NEXT_UP_NOTE =
    'forYou = what this user can pick up now: continueWatching (next episode of a series in progress) and newEpisodes (just aired in a series they follow). Answer with them FIRST, one line each, then at most two of the other picks. Do not call other search tools.';

/** Add the user's own next-up items (and their cards) to a recommendations result. */
function withNextUp(
    result: AssistantToolExecuteResult,
    nextUp: PersonalNextUp,
): AssistantToolExecuteResult {
    if (nextUp.rows.length === 0) return result;
    let summaryForModel = result.summaryForModel;
    try {
        const parsed: unknown = JSON.parse(result.summaryForModel);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            // First in the JSON, so it is the first thing the model reads.
            summaryForModel = JSON.stringify({
                forYou: {
                    continueWatching: nextUp.continueWatching,
                    newEpisodes: nextUp.newEpisodes,
                },
                forYouNote: NEXT_UP_NOTE,
                ...parsed,
            });
        }
    } catch {
        return result;
    }
    return { ...result, summaryForModel, media: [...nextUp.rows, ...(result.media ?? [])] };
}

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
        let likedTitles = liked.map((l) => l.title).filter((t): t is string => Boolean(t));

        // Few or no ratings is common; the watch history is then the taste signal.
        // Watched titles are also what the user must not be offered again.
        const [recentWatched, nextUp] = await Promise.all([
            likedTitles.length >= 3
                ? Promise.resolve([])
                : (async () => {
                      try {
                          return await getRecentWatchedWithTitles.all(ctx.sql, {
                              userId: ctx.userId,
                              limit: WATCHED_SEED_LIMIT,
                              access: searchAccessBoundary(ctx.accessCtx),
                          });
                      } catch {
                          return [];
                      }
                  })(),
            args.mood || args.includeWatched
                ? Promise.resolve<PersonalNextUp>({
                      continueWatching: [],
                      newEpisodes: [],
                      rows: [],
                  })
                : loadPersonalNextUp(ctx),
        ]);
        if (likedTitles.length < 3) {
            const seeds = recentWatched.map((w) => w.title).filter((t): t is string => Boolean(t));
            likedTitles = [...new Set([...likedTitles, ...seeds])];
        }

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
            return withNextUp(
                markKeywordFallback(
                    { summaryForModel: summarizeMediaForModel(picked, limit), media: picked },
                    args.mood
                        ? `the mood "${args.mood}" could not be used: these are the best reviewed titles, not matched to it`
                        : nextUp.rows.length > 0
                          ? 'besides forYou, these are well reviewed unwatched titles'
                          : 'these are the best reviewed unwatched titles, not matched to the user taste',
                ),
                nextUp,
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

        return withNextUp({ summaryForModel: summarizeMediaForModel(media, limit), media }, nextUp);
    },
};

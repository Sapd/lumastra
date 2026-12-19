// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `similar_to`: titles close to one named title, by the library's own
 * embeddings. The source title is resolved through the access-scoped lookup.
 * The neighbours of its STORED vector come from one scoped query (no embedding
 * call). Only a source without a stored vector is embedded from its text, and
 * only when that fails too do genres and tags rank the titles. Every path is
 * scoped to the caller's libraries and age limit, and puts unwatched first.
 *
 * @module server/assistant/assistant-tools/similar-to.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    similarToArgsSchema,
    type SimilarToArgs,
} from '../../../schemas/assistant-merged-tools.js';
import {
    findRelevantMediaByVector,
    getAllProviderKeywords,
} from '../../database/queries/assistant-rag.queries.js';
import {
    findMetadataCandidates,
    findNeighboursOfStoredVector,
    findStartedNeighbours,
    loadStoredVector,
    type StartedNeighbourRow,
} from '../../database/queries/assistant-similar.queries.js';
import { normalizeTag } from '../assistant-dossier/narrative.js';
import { markKeywordFallback, tryEmbed } from './embedding-fallback.js';
import { findMediaTool } from './find-media.tool.js';
import { toMediaSummary } from './media-summary.js';
import { searchAccessBoundary } from '../../utils/search-access-context.js';
import { summarizeMediaForModel } from './media-summary.js';
import { clampLimit } from './merged-helpers.js';
import { withSummaryFields } from './name-match.js';
import { resolveTitleForRead } from './resolve-title.js';
import {
    contentTags,
    rankByMetadataOverlap,
    unwatchedFirst,
    withinRuntime,
} from './similar-ranking.js';
import { refuseNotFound } from './write-result.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

const DEFAULT_N = 8;
const NOTHING_HAPPENED = 'Nothing was searched.';
/** Candidates fetched per wanted title, so unwatched ones can move up without emptying the list. */
const POOL_FACTOR = 3;
const POOL_MAX = 60;
/** The source title itself: it is never in the list, so say it IS in the library and whether it was seen. */
const sourceFields = (source: AssistantMovieRow): Record<string, unknown> => ({
    similarTo: source.title,
    similarToInLibrary: true,
    similarToWatched: Boolean(source.watched),
});
const WATCHED_NOTE =
    'Unwatched titles are listed first; "watched": true marks ones the user has already seen. Offer unwatched ones as new picks.';

export const similarToTool: AssistantTool<SimilarToArgs> = {
    name: ASSISTANT_TOOL_NAMES.SIMILAR_TO,
    description:
        'Titles similar to ONE named movie or series ("something like X"). "Like X but shorter": maxRuntimeMinutes. started:true = only ones the user began, unfinished ("already started", "angefangen").',
    argsSchema: similarToArgsSchema,

    async execute(
        args: SimilarToArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        // A read: one of several same-named works is fine (the result names it).
        const resolved = await resolveTitleForRead(ctx, args);
        if (resolved.kind === 'not_found') return refuseNotFound(args, NOTHING_HAPPENED);
        const source = resolved.row;
        const limit = clampLimit(ctx, args.n, DEFAULT_N);
        // A length limit throws candidates away: fetch more to keep the list full.
        const pool = Math.min(limit * POOL_FACTOR * (args.maxRuntimeMinutes ? 2 : 1), POOL_MAX);
        const mediaTypes = args.mediaType ? [args.mediaType] : ['movie', 'tv'];
        const started = performance.now();
        const done = (path: string, result: AssistantToolExecuteResult) => {
            ctx.logger?.info('similar_to executed', {
                path,
                ms: Math.round(performance.now() - started),
                returned: result.media?.length ?? 0,
            });
            return result;
        };

        if (args.started) return done('started', await startedNeighbours(source, args, ctx, limit));

        const stored = await findNeighboursOfStoredVector(ctx.sql, {
            sourceMediaId: source.media_id,
            userId: ctx.userId,
            access: searchAccessBoundary(ctx.accessCtx),
            mediaTypes,
            limit: pool,
        });
        if (stored.rows.length > 0) {
            return done(
                'stored_vector',
                present(source, stored.rows, limit, args.maxRuntimeMinutes),
            );
        }
        if (!stored.hasVector) {
            // The source was never embedded: embed its text, as before.
            const queryEmbeddingStr = await tryEmbed(
                ctx,
                [source.title, source.overview ?? ''].join('. ').slice(0, 1500),
            );
            if (queryEmbeddingStr !== null) {
                const rows = await findRelevantMediaByVector(ctx.sql, {
                    queryEmbeddingStr,
                    userId: ctx.userId,
                    access: searchAccessBoundary(ctx.accessCtx),
                    mediaTypes,
                });
                const near = rows
                    .map((row) => ({ ...row, similarity: Number(row.similarity ?? 0) }))
                    .sort((a, b) => a.similarity - b.similarity)
                    .filter((row) => row.media_id !== source.media_id)
                    .slice(0, pool);
                if (near.length > 0)
                    return done(
                        'text_embedding',
                        present(source, near, limit, args.maxRuntimeMinutes),
                    );
            }
        }
        return done('metadata', await metadataFallback(source, args, ctx, limit, pool));
    },
};

const STARTED_NOTE =
    'Only titles the user started but did not finish, nearest first; "progress" says where they stopped. Name the best fit and where they left off. If none is close, say so.';

/** Where the user stopped: last episode and what is left, or the movie's position. */
function progressOf(row: StartedNeighbourRow): Record<string, unknown> {
    if (row.media_type === 'movie') {
        const total = Number(row.runtime_seconds ?? 0);
        const at = Number(row.resume_seconds ?? 0);
        return {
            ...(total > 0 ? { percentWatched: Math.min(99, Math.round((at / total) * 100)) } : {}),
            resumeMinutes: Math.round(at / 60),
        };
    }
    const total = Number(row.episodes_total ?? 0);
    const done = Number(row.episodes_done ?? 0);
    return {
        ...(row.last_season != null && row.last_episode != null
            ? { lastWatched: `S${row.last_season}E${row.last_episode}` }
            : {}),
        episodesWatched: done,
        episodesLeft: Math.max(0, total - done),
    };
}

/**
 * `started: true`: the user's started-but-unfinished titles, ranked by distance
 * to the source (its stored vector, else its text embedding). Distance order is
 * kept; "unwatched first" would push exactly these to the back.
 */
async function startedNeighbours(
    source: AssistantMovieRow,
    args: SimilarToArgs,
    ctx: AssistantToolContext,
    limit: number,
): Promise<AssistantToolExecuteResult> {
    const vec =
        (await loadStoredVector(ctx.sql, source.media_id)) ??
        (await tryEmbed(ctx, [source.title, source.overview ?? ''].join('. ').slice(0, 1500)));
    if (vec === null) {
        return {
            summaryForModel: JSON.stringify({
                ...sourceFields(source),
                results: [],
                note: 'Could not rank the started titles. Use get_history kind "continue" and pick from what it lists.',
            }),
            media: [],
        };
    }
    const rows = await findStartedNeighbours(ctx.sql, {
        sourceMediaId: source.media_id,
        vec,
        userId: ctx.userId,
        access: searchAccessBoundary(ctx.accessCtx),
        mediaTypes: args.mediaType ? [args.mediaType] : ['movie', 'tv'],
        limit: Math.min(limit * (args.maxRuntimeMinutes ? 2 : 1), POOL_MAX),
    });
    const media = withinRuntime(rows, args.maxRuntimeMinutes).slice(0, limit);
    const summary = JSON.parse(summarizeMediaForModel(media, limit)) as {
        results?: Record<string, unknown>[];
    };
    const results = (summary.results ?? []).map((r, i) => ({
        ...r,
        progress: progressOf(media[i]),
    }));
    return {
        summaryForModel: JSON.stringify({
            ...sourceFields(source),
            ...summary,
            results,
            note: media.length > 0 ? STARTED_NOTE : 'The user has not started any similar title.',
        }),
        media,
    };
}

/** The result for neighbours that are already best-first. */
function present(
    source: AssistantMovieRow,
    rows: AssistantMovieRow[],
    limit: number,
    maxRuntimeMinutes?: number,
): AssistantToolExecuteResult {
    const media = unwatchedFirst(withinRuntime(rows, maxRuntimeMinutes), limit);
    const summary = JSON.parse(summarizeMediaForModel(media, limit)) as Record<string, unknown>;
    const result: AssistantToolExecuteResult = {
        summaryForModel: JSON.stringify({ ...sourceFields(source), ...summary }),
        media,
    };
    return media.some((m) => m.watched)
        ? withSummaryFields(result, { note: WATCHED_NOTE })
        : result;
}

/**
 * No usable vector: rank titles of the same kind by shared genres AND shared
 * content tags (format and release tags ignored), then rating. Only when no
 * title shares anything does it list well reviewed ones, and it says they are
 * NOT similar.
 */
async function metadataFallback(
    source: AssistantMovieRow,
    args: SimilarToArgs,
    ctx: AssistantToolContext,
    limit: number,
    pool: number,
): Promise<AssistantToolExecuteResult> {
    const genreNames = (toMediaSummary(source).genres ?? []).map(normalizeTag).filter(Boolean);
    const tags = contentTags(await getAllProviderKeywords(ctx.sql, source.media_id));
    const mediaType = args.mediaType ?? toMediaType(source.media_type);
    const candidates = await findMetadataCandidates(ctx.sql, {
        sourceMediaId: source.media_id,
        genres: genreNames,
        tags,
        userId: ctx.userId,
        access: searchAccessBoundary(ctx.accessCtx),
        mediaTypes: mediaType ? [mediaType] : ['movie', 'tv'],
        limit: 300,
    });
    const ranked = rankByMetadataOverlap(
        { mediaType: source.media_type, genres: genreNames, tags },
        candidates,
    );
    if (ranked.length > 0) {
        const media = unwatchedFirst(
            withinRuntime(
                ranked.slice(0, pool).map((r) => r.row),
                args.maxRuntimeMinutes,
            ),
            limit,
        );
        const summary = JSON.parse(summarizeMediaForModel(media, limit)) as Record<string, unknown>;
        const withTags = ranked.some((r) => r.sharedTags.length > 0);
        return markKeywordFallback(
            {
                summaryForModel: JSON.stringify({
                    ...sourceFields(source),
                    ...summary,
                    ...(media.some((m) => m.watched) ? { note: WATCHED_NOTE } : {}),
                }),
                media,
            },
            `these share the genres${withTags ? ' and themes' : ''} of "${source.title}"; they are not ranked by similarity`,
        );
    }
    const found = await findMediaTool.execute(
        { mediaType, sortBy: 'rating', limit: Math.min(limit + 1, 20) },
        ctx,
    );
    const media = withinRuntime(
        (found.media ?? []).filter((row) => row.media_id !== source.media_id),
        args.maxRuntimeMinutes,
    ).slice(0, limit);
    const summary = JSON.parse(summarizeMediaForModel(media, limit)) as Record<string, unknown>;
    return markKeywordFallback(
        { summaryForModel: JSON.stringify({ ...sourceFields(source), ...summary }), media },
        `no genre or theme match was possible: these are well reviewed titles, NOT similar ones; say so`,
    );
}

function toMediaType(value: string): 'movie' | 'tv' | undefined {
    return value === 'movie' || value === 'tv' ? value : undefined;
}

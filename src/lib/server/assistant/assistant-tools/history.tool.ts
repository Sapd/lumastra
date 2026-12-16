// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `get_history`: what the user watched, what they left unfinished, and their
 * viewing statistics.
 *
 * Merges the former analyze_viewing_history, get_audiobook_progress,
 * get_watch_history, get_watch_stats, get_my_stats and
 * get_shared_watch_history. `kind` picks the backend.
 *
 * @module server/assistant/assistant-tools/history.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    getHistoryArgsSchema,
    type GetHistoryArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { analyzeViewingHistoryTool } from './analyze-viewing-history.tool.js';
import { getAudiobookProgressTool } from './get-audiobook-progress.tool.js';
import { getMyStatsTool } from './get-my-stats.tool.js';
import { getSharedWatchHistoryTool } from './get-shared-watch-history.tool.js';
import { getWatchHistoryTool } from './get-watch-history.tool.js';
import { getWatchStatsTool } from './get-watch-stats.tool.js';
import { clampLimit, combineResults } from './merged-helpers.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export interface GetHistoryCaps {
    /** Audiobookshelf configured: "continue" includes listening positions. */
    audiobooks: boolean;
    /** The personal stats dashboard is enabled. */
    personalStats: boolean;
    /** Operator and caller both allow consented cross-user history. */
    shared: boolean;
}

/**
 * The answer for a shared-history question that cannot be served. Deliberately
 * the same whether the feature is off, the person does not exist, has not
 * consented, or has watched nothing.
 */
const NO_SHARED_HISTORY: AssistantToolExecuteResult = {
    summaryForModel: JSON.stringify({
        returnedCount: 0,
        results: [],
        note: 'No shared watch history is available for that person. Do not say why: they may not have opted in, may not exist, or may have watched nothing.',
    }),
};

export function buildGetHistoryTool(caps: GetHistoryCaps): AssistantTool<GetHistoryArgs> {
    const kinds = [
        `continue: started and not finished${caps.audiobooks ? ', plus audiobook positions (the only source for them)' : ''}`,
        'recent: watched lately',
        caps.personalStats
            ? 'stats: totals, genres, peak hours, completion rate for a period'
            : 'stats: all-time totals only, no per-month or per-genre breakdown',
        ...(caps.shared ? ['shared: what a named household member watched, if they share it'] : []),
    ];

    return {
        name: ASSISTANT_TOOL_NAMES.GET_HISTORY,
        description: `The user's own viewing history, the only source for what they watched or where they stopped. ${kinds.join('; ')}.`,
        argsSchema: getHistoryArgsSchema,

        async execute(
            args: GetHistoryArgs,
            ctx: AssistantToolContext,
        ): Promise<AssistantToolExecuteResult> {
            switch (args.kind) {
                case 'continue': {
                    const unfinished = analyzeViewingHistoryTool.execute(
                        {
                            mode: args.progress ?? 'nearly_finished',
                            limit: clampLimit(ctx, args.limit, 10, 25),
                        },
                        ctx,
                    );
                    if (!caps.audiobooks) return unfinished;
                    const [video, audiobooks] = await Promise.all([
                        unfinished,
                        getAudiobookProgressTool.execute(
                            { limit: clampLimit(ctx, args.limit, 5, 20) },
                            ctx,
                        ),
                    ]);
                    return combineResults({ unfinished: video, audiobooks });
                }
                case 'recent':
                    return getWatchHistoryTool.execute(
                        { mediaType: args.mediaType, limit: clampLimit(ctx, args.limit, 20) },
                        ctx,
                    );
                case 'stats':
                    return caps.personalStats
                        ? getMyStatsTool.execute({ period: args.period }, ctx)
                        : getWatchStatsTool.execute({ mediaType: args.mediaType }, ctx);
                case 'shared':
                    if (!caps.shared || !args.username) return NO_SHARED_HISTORY;
                    return getSharedWatchHistoryTool.execute(
                        {
                            username: args.username,
                            mediaType: args.mediaType,
                            limit: clampLimit(ctx, args.limit, 20),
                        },
                        ctx,
                    );
            }
        },
    };
}

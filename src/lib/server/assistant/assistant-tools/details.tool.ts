// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `get_details`: everything about one title; with `includeEpisodes`, also a
 * series' episodes and the user's progress (the former get_series_episodes).
 *
 * @module server/assistant/assistant-tools/details.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    getDetailsMergedArgsSchema,
    type GetDetailsMergedArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { getDetailsTool } from './get-details.tool.js';
import { getSeriesEpisodesTool } from './get-series-episodes.tool.js';
import { combineResults } from './merged-helpers.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export function buildGetDetailsTool(caps: {
    /** The caller's own watched state may be read (false on a shared surface). */
    personal: boolean;
}): AssistantTool<GetDetailsMergedArgs> {
    return {
        name: ASSISTANT_TOOL_NAMES.GET_DETAILS,
        description: `Everything about ONE named title: overview, cast, directors, genres, tags, ratings, runtime, age rating, library, audio and subtitle languages, seasons and episode counts.${
            caps.personal ? ' includeEpisodes: which episodes the user has left.' : ''
        }`,
        argsSchema: getDetailsMergedArgsSchema,

        async execute(
            args: GetDetailsMergedArgs,
            ctx: AssistantToolContext,
        ): Promise<AssistantToolExecuteResult> {
            const details = getDetailsTool.execute(
                { title: args.title, year: args.year, mediaType: args.mediaType },
                ctx,
            );
            if (!args.includeEpisodes || !caps.personal || args.mediaType === 'movie') {
                return details;
            }
            const [info, episodes] = await Promise.all([
                details,
                getSeriesEpisodesTool.execute(
                    { title: args.title, year: args.year, season: args.season },
                    ctx,
                ),
            ]);
            return combineResults({ details: info, episodes });
        },
    };
}

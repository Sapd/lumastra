// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `tv_guide`: the Live TV programme guide. Merges the former whats_on_tv
 * (what is on now or at a time) and search_tv_guide (when is X on).
 *
 * @module server/assistant/assistant-tools/tv-guide.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import { tvGuideArgsSchema, type TvGuideArgs } from '../../../schemas/assistant-merged-tools.js';
import { searchTvGuideTool } from './search-tv-guide.tool.js';
import { whatsOnTvTool } from './whats-on-tv.tool.js';
import { parseSummary } from './merged-helpers.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export const tvGuideTool: AssistantTool<TvGuideArgs> = {
    name: ASSISTANT_TOOL_NAMES.TV_GUIDE,
    description:
        'Live TV guide: what is on (one channel or all), now or at atTime; or with query, when something is on in the coming days. Report the real programme, time, channel and the window the result names; never invent a schedule.',
    argsSchema: tvGuideArgsSchema,

    async execute(
        args: TvGuideArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        if (args.query) {
            const result = await searchTvGuideTool.execute({ query: args.query }, ctx);
            // A guide search covers all channels over the coming days. Say so
            // when the model also asked for a channel or a time.
            const ignored = (['channel', 'atTime', 'daysAhead'] as const).filter(
                (name) => args[name] !== undefined,
            );
            if (ignored.length === 0) return result;
            const summary = parseSummary(result);
            if (!summary || typeof summary !== 'object') return result;
            return {
                ...result,
                summaryForModel: JSON.stringify({
                    ...summary,
                    argumentsNotApplied: ignored,
                    notAppliedNote: `A search by query looks at every channel over the coming days: ${ignored.join(', ')} had NO effect. Pick the matching entries yourself, or call again without query to see one channel at one time.`,
                }),
            };
        }
        return whatsOnTvTool.execute(
            { channel: args.channel, atTime: args.atTime, daysAhead: args.daysAhead },
            ctx,
        );
    },
};

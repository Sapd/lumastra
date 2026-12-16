// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `search_music`: everything about music in one tool.
 *
 * Merges the former search_music (named lookup), get_top_music (the user's
 * most played), get_music_picks (personal picks) and find_music_by_vibe
 * (matching a described sound). `mode` picks the backend.
 *
 * @module server/assistant/assistant-tools/music.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    searchMusicMergedArgsSchema,
    type SearchMusicMergedArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { findMusicByVibeTool } from './find-music-by-vibe.tool.js';
import { getMusicPicksTool } from './get-music-picks.tool.js';
import { getTopMusicTool } from './get-top-music.tool.js';
import { searchMusicTool } from './search-music.tool.js';
import { clampLimit, notAvailable } from './merged-helpers.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export interface SearchMusicCaps {
    /** Text-to-sound search is configured (`features.textToSound`). */
    vibe: boolean;
    /** The caller's own listening data may be read (false on a shared surface). */
    personal: boolean;
}

const NEEDS_QUERY = (mode: string): AssistantToolExecuteResult => ({
    summaryForModel: JSON.stringify({
        ok: false,
        reason: 'missing_query',
        note: `mode "${mode}" needs a query. Nothing was searched.`,
    }),
});

export function buildSearchMusicTool(caps: SearchMusicCaps): AssistantTool<SearchMusicMergedArgs> {
    const modes = [
        'search: a NAMED song, album or artist',
        ...(caps.personal
            ? ['top: what the user plays most', 'picks: personal recommendations']
            : []),
        ...(caps.vibe ? ['vibe: match a described SOUND'] : []),
    ];

    return {
        name: ASSISTANT_TOOL_NAMES.SEARCH_MUSIC,
        description: `Music in the library, never movies. ${modes.join('; ')}.${
            caps.vibe
                ? ' If vibe returns no_confident_match, say so; never fill the gap with titles.'
                : ' Music cannot be filtered by mood, genre or decade here: say so, and do not pass a mood as a name.'
        }`,
        argsSchema: searchMusicMergedArgsSchema,

        async execute(
            args: SearchMusicMergedArgs,
            ctx: AssistantToolContext,
        ): Promise<AssistantToolExecuteResult> {
            switch (args.mode) {
                case 'search':
                    if (!args.query) return NEEDS_QUERY('search');
                    return searchMusicTool.execute(
                        {
                            query: args.query.slice(0, 200),
                            limit: clampLimit(ctx, args.limit, 10, 25),
                        },
                        ctx,
                    );
                case 'top':
                    if (!caps.personal) {
                        return notAvailable('Listening history is not available in this context.');
                    }
                    return getTopMusicTool.execute(
                        { period: args.period, limit: clampLimit(ctx, args.limit, 10, 30) },
                        ctx,
                    );
                case 'picks':
                    if (!caps.personal) {
                        return notAvailable('Personal picks are not available in this context.');
                    }
                    return getMusicPicksTool.execute(
                        { limit: clampLimit(ctx, args.limit, 10, 30) },
                        ctx,
                    );
                case 'vibe':
                    if (!caps.vibe) {
                        return notAvailable(
                            'Searching music by sound, mood, genre or decade is not available on this server. Say so plainly; do not pass the mood to mode "search".',
                        );
                    }
                    if (!args.query) return NEEDS_QUERY('vibe');
                    return findMusicByVibeTool.execute(
                        { query: args.query, limit: clampLimit(ctx, args.limit, 10, 30) },
                        ctx,
                    );
            }
        },
    };
}

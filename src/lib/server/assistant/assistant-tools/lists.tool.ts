// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `get_lists`: the user's own lists.
 *
 * Merges the former get_watchlist, get_playlists, get_playlist_items,
 * get_my_ratings, get_my_requests and get_libraries. `kind` picks the backend.
 *
 * @module server/assistant/assistant-tools/lists.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import { getListsArgsSchema, type GetListsArgs } from '../../../schemas/assistant-merged-tools.js';
import { getLibrariesTool } from './get-libraries.tool.js';
import { getMyRatingsTool } from './get-my-ratings.tool.js';
import { getMyRequestsTool } from './get-my-requests.tool.js';
import { getPlaylistItemsTool } from './get-playlist-items.tool.js';
import { getPlaylistsTool } from './get-playlists.tool.js';
import { getWatchlistTool } from './get-watchlist.tool.js';
import { clampLimit } from './merged-helpers.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export const getListsTool: AssistantTool<GetListsArgs> = {
    name: ASSISTANT_TOOL_NAMES.GET_LISTS,
    description:
        "The user's own lists: watchlist, playlists, playlist_items, ratings, requests (with status), libraries. Never describe what is on a playlist from its name and count.",
    argsSchema: getListsArgsSchema,

    async execute(
        args: GetListsArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        switch (args.kind) {
            case 'watchlist':
                return getWatchlistTool.execute(
                    { mediaType: args.mediaType, limit: clampLimit(ctx, args.limit, 20) },
                    ctx,
                );
            case 'playlists':
                return getPlaylistsTool.execute({}, ctx);
            case 'playlist_items':
                if (!args.name) {
                    return {
                        summaryForModel: JSON.stringify({
                            ok: false,
                            reason: 'missing_name',
                            note: 'kind "playlist_items" needs the playlist name. Call kind "playlists" first to see the names.',
                        }),
                    };
                }
                return getPlaylistItemsTool.execute(
                    { name: args.name, limit: clampLimit(ctx, args.limit, 25) },
                    ctx,
                );
            case 'ratings':
                return getMyRatingsTool.execute(
                    { minRating: args.minRating, limit: clampLimit(ctx, args.limit, 20) },
                    ctx,
                );
            case 'requests':
                return getMyRequestsTool.execute({}, ctx);
            case 'libraries':
                return getLibrariesTool.execute({}, ctx);
        }
    },
};

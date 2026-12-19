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
import { untrustedInline } from './untrusted-text.js';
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
        'The user\'s own lists: watchlist, playlists, playlist_items, ratings, requests (with status), libraries. Never describe what is on a playlist from its name and count. For "new on <service>": curated_items with that name.',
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
            case 'curated':
                // A name means one list: the model often asks this way, and a
                // second round for the items is one it may not get.
                return args.name
                    ? curatedItems(args.name, clampLimit(ctx, args.limit, CURATED_LIMIT), ctx)
                    : curatedNames(ctx);
            case 'curated_items':
                return curatedItems(args.name, clampLimit(ctx, args.limit, CURATED_LIMIT), ctx);
        }
    },
};

const CURATED_LIMIT = 12;

function refuse(reason: string, note: string): AssistantToolExecuteResult {
    return { summaryForModel: JSON.stringify({ ok: false, reason, note }) };
}

async function curatedNames(ctx: AssistantToolContext): Promise<AssistantToolExecuteResult> {
    if (ctx.user.isAgeRestricted)
        return refuse('not_available', 'Curated lists are not available.');
    const { listCuratedLists } = await import('../curated-list-cards.js');
    const lists = (await listCuratedLists()).filter((list) => list.itemCount > 0);
    return {
        summaryForModel: JSON.stringify({
            ok: true,
            lists: lists.map((list) => ({ id: list.id, name: list.name, items: list.itemCount })),
            note: 'Call kind "curated_items" with a name to see one list.',
        }),
    };
}

async function curatedItems(
    name: string | undefined,
    limit: number,
    ctx: AssistantToolContext,
): Promise<AssistantToolExecuteResult> {
    if (!name) {
        return refuse(
            'missing_name',
            'kind "curated_items" needs the list name. Call kind "curated" first to see the names.',
        );
    }
    if (ctx.user.isAgeRestricted)
        return refuse('not_available', 'Curated lists are not available.');
    const { resolveCuratedGroup, loadCuratedListCards } = await import('../curated-list-cards.js');
    const group = await resolveCuratedGroup(name);
    if (!group) {
        // The names come along, so the retry needs no extra round.
        const { listCuratedLists } = await import('../curated-list-cards.js');
        const names = (await listCuratedLists().catch(() => []))
            .filter((list) => list.itemCount > 0)
            .map((list) => list.name);
        return {
            summaryForModel: JSON.stringify({
                ok: false,
                reason: 'unknown_list',
                lists: names,
                note: 'No curated list has that name. Call kind "curated_items" again with one of these names.',
            }),
        };
    }
    const cards = await loadCuratedListCards(ctx.sql, ctx.user, ctx.accessCtx, group, {
        limit,
        includeWatched: true,
    });
    if (cards.length === 0) {
        return {
            summaryForModel: JSON.stringify({
                ok: true,
                list: group.label,
                items: [],
                note: 'Nothing on this list is in the library or can be requested by this user.',
            }),
        };
    }
    return {
        summaryForModel: JSON.stringify({
            ok: true,
            list: group.label,
            items: cards.map((card) => ({
                title: untrustedInline(card.title, 120),
                type: card.mediaType,
                inLibrary: card.isAvailable,
                ...(card.isAvailable ? {} : { requestable: true }),
            })),
            note: 'The cards are on screen. Do not repeat every title in prose. Titles with requestable: true are not in the library yet.',
        }),
        ui: [
            {
                type: 'cards',
                layout: 'carousel',
                title: untrustedInline(group.label, 80),
                items: cards,
            },
        ],
    };
}

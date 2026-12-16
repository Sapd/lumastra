// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `search_books`: audiobooks (Audiobookshelf) and books, manga, comics
 * (Kavita). Merges the former search_audiobooks and search_books.
 *
 * @module server/assistant/assistant-tools/books.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    searchBooksMergedArgsSchema,
    type SearchBooksMergedArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { searchAudiobooksTool } from './search-audiobooks.tool.js';
import { searchBooksTool } from './search-books.tool.js';
import { combineResults, notAvailable } from './merged-helpers.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export interface SearchBooksCaps {
    audiobooks: boolean;
    books: boolean;
}

export function buildSearchBooksTool(caps: SearchBooksCaps): AssistantTool<SearchBooksMergedArgs> {
    const kinds = [
        ...(caps.audiobooks ? ['audiobooks'] : []),
        ...(caps.books ? ['books, manga and comics'] : []),
    ].join(' and ');
    return {
        name: ASSISTANT_TOOL_NAMES.SEARCH_BOOKS,
        description: `Search ${kinds} by title, author or series. Separate from movies and series.`,
        argsSchema: searchBooksMergedArgsSchema,

        async execute(
            args: SearchBooksMergedArgs,
            ctx: AssistantToolContext,
        ): Promise<AssistantToolExecuteResult> {
            const kind = args.kind ?? 'any';
            const wantAudio = caps.audiobooks && kind !== 'book';
            const wantBooks = caps.books && kind !== 'audiobook';
            if (!wantAudio && !wantBooks) {
                return notAvailable(
                    kind === 'audiobook'
                        ? 'Audiobooks are not available on this server.'
                        : 'Books are not available on this server.',
                );
            }
            if (wantAudio && !wantBooks) {
                return searchAudiobooksTool.execute({ query: args.query }, ctx);
            }
            if (wantBooks && !wantAudio) return searchBooksTool.execute({ query: args.query }, ctx);
            const [audiobooks, books] = await Promise.all([
                searchAudiobooksTool.execute({ query: args.query }, ctx),
                searchBooksTool.execute({ query: args.query }, ctx),
            ]);
            return combineResults({ audiobooks, books });
        },
    };
}

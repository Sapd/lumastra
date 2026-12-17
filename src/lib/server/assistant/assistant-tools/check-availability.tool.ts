// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `check_availability` tool — resolve a specific title (optionally by year)
 * to a concrete library item with watch/request status.
 *
 * @module server/assistant/assistant-tools/check-availability.tool
 */

import {
    checkAvailabilityArgsSchema,
    ASSISTANT_BACKEND_NAMES,
    type CheckAvailabilityArgs,
} from '../../../schemas/assistant-tools.js';
import {
    searchMediaByTitle,
    type AssistantMovieRow,
} from '../../database/queries/assistant-rag.queries.js';
import { searchAccessBoundary } from '../../utils/search-access-context.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';
import { summarizeMediaForModel } from './media-summary.js';
import { nameMatchFields, withSummaryFields } from './name-match.js';

export const checkAvailabilityTool: AssistantTool<CheckAvailabilityArgs> = {
    name: ASSISTANT_BACKEND_NAMES.CHECK_AVAILABILITY,
    description:
        "Check whether a SPECIFIC named title is in the user's accessible library and whether it can be watched or requested. Returns availability information plus the item as a card. Use when the user asks about a specific title by name (e.g. 'Is The Matrix available?').",
    argsSchema: checkAvailabilityArgsSchema,

    async execute(
        args: CheckAvailabilityArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        const rows: AssistantMovieRow[] = await searchMediaByTitle(ctx.sql, {
            title: args.title,
            year: args.year,
            userId: ctx.userId,
            access: searchAccessBoundary(ctx.accessCtx),
        });

        ctx.logger?.debug('check_availability executed', {
            title: args.title,
            found: rows.length,
        });

        return withSummaryFields(
            { summaryForModel: summarizeMediaForModel(rows), media: rows },
            nameMatchFields(args.title, rows, ctx),
        );
    },
};

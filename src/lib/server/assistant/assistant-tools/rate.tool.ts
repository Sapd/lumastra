// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `set_rating`: set or remove the caller's own rating for one title.
 *
 * Direct in round 1; after a tool result entered the turn it is only
 * proposed. A NEW rating comes with an Undo (remove it again). Changing or
 * removing an existing rating has no Undo: the previous value is not read.
 *
 * @module server/assistant/assistant-tools/rate.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    setRatingMergedArgsSchema,
    type SetRatingMergedArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { applyRating } from '../assistant-writes.js';
import { resolveTitleForWrite } from './resolve-title.js';
import { proposeAction, proposeUndo, toWriteTarget } from './write-flow.js';
import {
    mediaRef,
    mediaYear,
    refuseAmbiguous,
    refuseFailed,
    refuseNotFound,
    refuseWritesDisabled,
    writeOk,
} from './write-result.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

const NOTHING_HAPPENED = 'The rating was not saved.';

export const setRatingMergedTool: AssistantTool<SetRatingMergedArgs> = {
    name: ASSISTANT_TOOL_NAMES.SET_RATING,
    description:
        "Set or remove the user's OWN rating of ONE title, only when they stated an opinion AND asked to save it.",
    argsSchema: setRatingMergedArgsSchema,
    writeClass: 'direct',

    async execute(
        args: SetRatingMergedArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        if (!ctx.writesAllowed) return refuseWritesDisabled(NOTHING_HAPPENED);
        if (ctx.user.isAgeRestricted) return refuseWritesDisabled(NOTHING_HAPPENED);

        const resolved = await resolveTitleForWrite(ctx, args);
        if (resolved.kind === 'not_found') return refuseNotFound(args, NOTHING_HAPPENED);
        if (resolved.kind === 'ambiguous') {
            return refuseAmbiguous(resolved.candidates, NOTHING_HAPPENED);
        }
        const row = resolved.row;
        const target = toWriteTarget(row);
        const shared = { title: row.title, year: mediaYear(row), ref: mediaRef(row) };

        if (ctx.confirmRequired) {
            return proposeAction(ctx, {
                kind: 'set_rating',
                payload: { item: target, rating: args.rating },
                summary:
                    args.rating === null
                        ? `Remove your rating of ${row.title}`
                        : `Rate ${row.title} ${args.rating}/10`,
                display: { titles: [row.title], rating: args.rating },
                nothingHappened: NOTHING_HAPPENED,
                extra: { ...shared, rating: args.rating },
            });
        }

        try {
            const outcome = await applyRating(
                { sql: ctx.sql, user: ctx.user },
                target,
                args.rating,
            );
            if (outcome.status === 'not_found') return refuseNotFound(args, NOTHING_HAPPENED);
            if (args.rating === null) {
                const cleared = outcome.status === 'changed';
                return writeOk({
                    action: 'cleared',
                    ...shared,
                    hadRating: cleared,
                    note: cleared
                        ? 'The rating was removed.'
                        : 'There was no rating to remove: nothing changed.',
                });
            }
            const undo = outcome.wasNewRating
                ? await proposeUndo(
                      ctx,
                      'set_rating',
                      { item: target, rating: null },
                      `Undo: remove your rating of ${row.title}`,
                  )
                : {};
            return {
                ...writeOk({
                    action: 'rated',
                    ...shared,
                    rating: args.rating,
                    wasNewRating: outcome.wasNewRating,
                    note: `Saved a rating of ${args.rating}/10.`,
                }),
                ui: [
                    {
                        type: 'change',
                        kind: 'set_rating',
                        summary: `Rated ${row.title} ${args.rating}/10`.slice(0, 200),
                        display: { titles: [row.title], rating: args.rating },
                        ...undo,
                    },
                ],
            };
        } catch (err) {
            ctx.logger?.warn('set_rating failed', {
                title: args.title,
                error: err instanceof Error ? err.name : String(err),
            });
            return refuseFailed(NOTHING_HAPPENED);
        }
    },
};

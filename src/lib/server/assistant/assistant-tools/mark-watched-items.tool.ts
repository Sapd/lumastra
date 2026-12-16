// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `mark_watched`: mark titles as watched or unwatched in the caller's own
 * watch state. Up to five titles directly (with Undo); more, or a call made
 * after a tool result entered the turn, only as a pending action.
 *
 * Whole-title granularity: for a series it applies to every season and
 * episode. There is no per-episode option here.
 *
 * @module server/assistant/assistant-tools/mark-watched-items.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    markWatchedItemsArgsSchema,
    type MarkWatchedItemsArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { applyWatched, type WriteTarget } from '../assistant-writes.js';
import {
    DIRECT_ITEMS_MAX,
    proposeAction,
    proposeUndo,
    resolveItems,
    toWriteTarget,
    unresolvedNote,
} from './write-flow.js';
import { mediaRef, refuseFailed, refuseWritesDisabled, writeOk } from './write-result.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

const NOTHING_HAPPENED = 'Nothing was marked.';

export const markWatchedItemsTool: AssistantTool<MarkWatchedItemsArgs> = {
    name: ASSISTANT_TOOL_NAMES.MARK_WATCHED,
    description:
        'Mark movies or series watched or unwatched for the user, only when they asked. Whole titles only: a series is marked with EVERY episode. Asked for one episode? Say that is not possible here and offer the whole series.',
    argsSchema: markWatchedItemsArgsSchema,
    writeClass: 'direct',

    async execute(
        args: MarkWatchedItemsArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        if (!ctx.writesAllowed) return refuseWritesDisabled(NOTHING_HAPPENED);
        const { rows, unresolved } = await resolveItems(ctx, args.items);
        if (rows.length === 0) {
            return {
                summaryForModel: JSON.stringify({
                    ok: false,
                    reason: unresolved.some((u) => u.reason === 'ambiguous')
                        ? 'ambiguous'
                        : 'not_found',
                    ...unresolvedNote(unresolved),
                    note: NOTHING_HAPPENED,
                }),
            };
        }
        const targets = rows.map(toWriteTarget);
        const titles = targets.map((t) => t.title);
        const word = args.watched ? 'watched' : 'unwatched';

        // Un-watching a series wipes the watched state of every episode, and
        // the Undo ("mark watched") cannot bring back which episodes had been
        // seen. That is not a small, reversible edit: always a card.
        const wipesSeriesProgress = !args.watched && targets.some((t) => t.mediaType === 'tv');

        if (ctx.confirmRequired || wipesSeriesProgress || targets.length > DIRECT_ITEMS_MAX) {
            return proposeAction(ctx, {
                kind: 'mark_watched',
                payload: { watched: args.watched, items: targets },
                summary: `Mark as ${word}: ${titles.join(', ')}`,
                display: { titles, watched: args.watched },
                nothingHappened: NOTHING_HAPPENED,
                extra: { watched: args.watched, titles, ...unresolvedNote(unresolved) },
            });
        }

        const results: Array<Record<string, unknown>> = [];
        const changed: WriteTarget[] = [];
        try {
            for (const [index, target] of targets.entries()) {
                const status = await applyWatched(
                    { sql: ctx.sql, user: ctx.user },
                    target,
                    args.watched,
                );
                if (status === 'changed') changed.push(target);
                results.push({
                    title: target.title,
                    ref: mediaRef(rows[index]),
                    result: status === 'changed' ? `marked_${word}` : 'not_found',
                    ...(target.mediaType === 'tv' && status === 'changed'
                        ? { fannedOutToWholeSeries: true }
                        : {}),
                });
            }
        } catch (err) {
            ctx.logger?.warn('mark_watched failed', {
                error: err instanceof Error ? err.name : String(err),
            });
            if (changed.length === 0) return refuseFailed(NOTHING_HAPPENED);
            results.push({ result: 'failed', note: 'The remaining titles were NOT changed.' });
        }

        if (changed.length === 0) {
            return {
                summaryForModel: JSON.stringify({
                    ok: false,
                    reason: 'not_found',
                    results,
                    ...unresolvedNote(unresolved),
                    note: NOTHING_HAPPENED,
                }),
            };
        }
        const changedTitles = changed.map((t) => t.title);
        const undo = await proposeUndo(
            ctx,
            'mark_watched',
            { watched: !args.watched, items: changed },
            `Undo: mark as ${args.watched ? 'unwatched' : 'watched'}: ${changedTitles.join(', ')}`,
        );
        return {
            ...writeOk({
                action: `marked_${word}`,
                results,
                ...unresolvedNote(unresolved),
                note: changed.some((t) => t.mediaType === 'tv')
                    ? `For a series the WHOLE show, every season and episode, is now ${word}. Tell the user it applied to the entire show.`
                    : `Marked as ${word}.`,
            }),
            ui: [
                {
                    type: 'change',
                    kind: 'mark_watched',
                    summary: `Marked as ${word}: ${changedTitles.join(', ')}`.slice(0, 200),
                    display: { titles: changedTitles, watched: args.watched },
                    ...undo,
                },
            ],
        };
    },
};

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `edit_watchlist`: add titles to, or remove them from, the caller's own
 * watchlist. Replaces add_to_watchlist and remove_from_watchlist.
 *
 * A small, reversible edit, so up to five titles are written in the turn and
 * come with an Undo. More than five, or any call made after a tool result
 * entered the turn (`ctx.confirmRequired`), is only proposed: the user
 * confirms on a card.
 *
 * @module server/assistant/assistant-tools/edit-watchlist.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    editWatchlistArgsSchema,
    type EditWatchlistArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { applyWatchlist, type WriteTarget } from '../assistant-writes.js';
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

const NOTHING_HAPPENED = 'Nothing was changed on the watchlist.';

export const editWatchlistTool: AssistantTool<EditWatchlistArgs> = {
    name: ASSISTANT_TOOL_NAMES.EDIT_WATCHLIST,
    description:
        "Add titles to or remove them from the user's OWN watchlist, only when they asked for it in their latest message. More than 5 titles need their confirmation on a card.",
    argsSchema: editWatchlistArgsSchema,
    writeClass: 'direct',

    async execute(
        args: EditWatchlistArgs,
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

        if (ctx.confirmRequired || targets.length > DIRECT_ITEMS_MAX) {
            return proposeAction(ctx, {
                kind: 'watchlist',
                payload: { op: args.op, items: targets },
                summary: `${args.op === 'add' ? 'Add to' : 'Remove from'} watchlist: ${titles.join(', ')}`,
                display: { titles, op: args.op },
                nothingHappened: NOTHING_HAPPENED,
                extra: { op: args.op, titles, ...unresolvedNote(unresolved) },
            });
        }

        const results: Array<Record<string, unknown>> = [];
        const changed: WriteTarget[] = [];
        try {
            for (const [index, target] of targets.entries()) {
                const status = await applyWatchlist(
                    { sql: ctx.sql, user: ctx.user },
                    args.op,
                    target,
                );
                if (status === 'changed') changed.push(target);
                results.push({
                    title: target.title,
                    ref: mediaRef(rows[index]),
                    result:
                        status === 'changed'
                            ? args.op === 'add'
                                ? 'added'
                                : 'removed'
                            : status === 'noop'
                              ? args.op === 'add'
                                  ? 'already_on_watchlist'
                                  : 'was_not_on_watchlist'
                              : 'not_found',
                });
            }
        } catch (err) {
            ctx.logger?.warn('edit_watchlist failed', {
                error: err instanceof Error ? err.name : String(err),
            });
            if (changed.length === 0) return refuseFailed(NOTHING_HAPPENED);
            results.push({ result: 'failed', note: 'The remaining titles were NOT changed.' });
        }

        if (changed.length === 0) {
            return writeOk({
                action: 'noop',
                results,
                ...unresolvedNote(unresolved),
                note: 'Nothing changed: see each result. "already_on_watchlist" and "was_not_on_watchlist" are not successes to report as done.',
            });
        }
        const changedTitles = changed.map((t) => t.title);
        const inverse = args.op === 'add' ? 'remove' : 'add';
        const undo = await proposeUndo(
            ctx,
            'watchlist',
            { op: inverse, items: changed },
            `Undo: ${inverse === 'add' ? 'add back to' : 'remove from'} watchlist: ${changedTitles.join(', ')}`,
        );
        return {
            ...writeOk({
                action: args.op === 'add' ? 'added' : 'removed',
                results,
                ...unresolvedNote(unresolved),
                note: 'Report each title by its own result. The user sees an Undo button.',
            }),
            ui: [
                {
                    type: 'change',
                    kind: 'watchlist',
                    summary:
                        `${args.op === 'add' ? 'Added to' : 'Removed from'} watchlist: ${changedTitles.join(', ')}`.slice(
                            0,
                            200,
                        ),
                    display: { titles: changedTitles, op: args.op },
                    ...undo,
                },
            ],
        };
    },
};

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `show_cards`: put real media cards on screen.
 *
 * The model passes refs; the server builds the cards. A ref is honoured only
 * when a tool returned that row earlier in THIS request (`ctx.surfaced`):
 * those rows came out of queries scoped by this request's access context, so
 * a ref the model invented, remembered from training or read out of an
 * injected overview resolves to nothing and is dropped. The model never
 * writes markup and never supplies a title, poster or link.
 *
 * @module server/assistant/assistant-tools/show-cards.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    showCardsArgsSchema,
    type ShowCardsArgs,
} from '../../../schemas/assistant-merged-tools.js';
import type { RecommendedMovie } from '../../../schemas/assistant-types.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import { untrustedInline } from './untrusted-text.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export type CardBuilder = (rows: AssistantMovieRow[]) => RecommendedMovie[];

/**
 * @param buildCards turns scoped rows into client cards (injected so this
 *   module does not import the service that owns the card shape).
 */
export function buildShowCardsTool(buildCards: CardBuilder): AssistantTool<ShowCardsArgs> {
    return {
        name: ASSISTANT_TOOL_NAMES.SHOW_CARDS,
        description:
            'Show titles as cards with poster and buttons. Pass refs that a tool returned earlier in THIS answer; others are ignored. Call it after the search, whenever you recommend or list titles.',
        argsSchema: showCardsArgsSchema,
        uiOnly: true,

        async execute(
            args: ShowCardsArgs,
            ctx: AssistantToolContext,
        ): Promise<AssistantToolExecuteResult> {
            const rows: AssistantMovieRow[] = [];
            const shown: string[] = [];
            const dropped: string[] = [];
            const seen = new Set<string>();
            for (const raw of args.refs) {
                // Accept the ref as the model may write it in prose: "ref:550:movie".
                const ref = raw.trim().replace(/^ref:/i, '');
                if (seen.has(ref)) continue;
                seen.add(ref);
                const row = ctx.surfaced?.get(ref);
                if (row) {
                    rows.push(row);
                    shown.push(ref);
                } else {
                    dropped.push(untrustedInline(ref, 80));
                }
            }
            if (rows.length === 0) {
                return {
                    summaryForModel: JSON.stringify({
                        ok: false,
                        reason: 'unknown_refs',
                        dropped,
                        note: 'No cards were shown: none of these refs came from a tool result in this answer. Search first, then pass the refs from that result.',
                    }),
                };
            }
            const title = args.title ? untrustedInline(args.title, 80) : '';
            return {
                summaryForModel: JSON.stringify({
                    ok: true,
                    shown,
                    ...(dropped.length > 0
                        ? {
                              dropped,
                              note: 'The dropped refs did not come from a tool result in this answer and were NOT shown. Do not mention those titles as shown.',
                          }
                        : { note: 'The cards are on screen. Do not repeat every title in prose.' }),
                }),
                ui: [
                    {
                        type: 'cards',
                        layout: args.layout ?? 'carousel',
                        ...(title ? { title } : {}),
                        items: buildCards(rows),
                    },
                ],
            };
        },
    };
}

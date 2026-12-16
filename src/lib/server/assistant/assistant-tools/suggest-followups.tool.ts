// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `suggest_followups`: up to four buttons with a next question under the
 * answer. Validated like the homepage chips: plain text, 60 characters, no
 * link, no markup, no tool name.
 *
 * @module server/assistant/assistant-tools/suggest-followups.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    suggestFollowupsArgsSchema,
    type SuggestFollowupsArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { validateChips } from '../chip-validation.js';
import type { AssistantTool, AssistantToolExecuteResult } from './types.js';

export const FOLLOWUPS_MAX = 4;

export const suggestFollowupsTool: AssistantTool<SuggestFollowupsArgs> = {
    name: ASSISTANT_TOOL_NAMES.SUGGEST_FOLLOWUPS,
    description: 'Optional, once: offer short follow-up questions as buttons under your answer.',
    argsSchema: suggestFollowupsArgsSchema,
    uiOnly: true,

    async execute(args: SuggestFollowupsArgs): Promise<AssistantToolExecuteResult> {
        const chips = validateChips(args.chips, FOLLOWUPS_MAX);
        if (chips.length === 0) {
            return {
                summaryForModel: JSON.stringify({
                    ok: false,
                    note: 'No follow-ups were shown: each must be plain text of at most 60 characters, without links or markup.',
                }),
            };
        }
        return {
            summaryForModel: JSON.stringify({ ok: true, shown: chips.length }),
            ui: [{ type: 'followups', chips }],
        };
    },
};

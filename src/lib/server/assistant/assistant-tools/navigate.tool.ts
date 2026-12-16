// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `navigate`: offer the user a button to one of a fixed set of pages.
 *
 * Exact-match allowlist. The route is never joined, normalised or decoded:
 * anything that is not one of the listed strings (a query, a fragment, an
 * admin page, another origin, an encoded path) is refused. The client renders
 * a link the user clicks; it never navigates by itself.
 *
 * @module server/assistant/assistant-tools/navigate.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    NAVIGATE_ROUTES,
    navigateArgsSchema,
    type NavigateArgs,
} from '../../../schemas/assistant-merged-tools.js';
import type { AssistantTool, AssistantToolExecuteResult } from './types.js';

const ALLOWED: ReadonlySet<string> = new Set(NAVIGATE_ROUTES);

export const navigateTool: AssistantTool<NavigateArgs> = {
    name: ASSISTANT_TOOL_NAMES.NAVIGATE,
    description: `Offer a button to one page, when the user asks where something is. route is one of: ${NAVIGATE_ROUTES.join(', ')}.`,
    argsSchema: navigateArgsSchema,
    uiOnly: true,

    async execute(args: NavigateArgs): Promise<AssistantToolExecuteResult> {
        if (!ALLOWED.has(args.route)) {
            return {
                summaryForModel: JSON.stringify({
                    ok: false,
                    reason: 'route_not_allowed',
                    note: `No button was shown. Allowed routes: ${NAVIGATE_ROUTES.join(', ')}.`,
                }),
            };
        }
        return {
            summaryForModel: JSON.stringify({
                ok: true,
                note: 'A button to that page is shown. The user decides whether to open it.',
            }),
            ui: [{ type: 'client_action', action: 'navigate', href: args.route }],
        };
    },
};

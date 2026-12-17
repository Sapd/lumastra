// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `app_help`: how to do something in the app itself ("how do I connect the
 * Jellyfin app", "where do I set the subtitle language").
 *
 * Read-only. The answer comes from the curated registry in
 * `../app-help/app-help-registry.ts`: steps that quote the real UI labels in
 * the answer language, and at most one button (a page or a dialog) the user
 * clicks. The registry is filtered per caller by feature flags and
 * permissions, so a topic the caller cannot use is neither listed in the tool
 * description nor answerable.
 *
 * The button is never built from model text: its target comes from the topic,
 * and is checked here against the same whitelists the client uses.
 *
 * @module server/assistant/assistant-tools/app-help.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    NAVIGATE_ROUTES,
    appHelpArgsSchema,
    type AppHelpArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { ASSISTANT_DIALOG_IDS, type AssistantUiBlock } from '../../../schemas/assistant-ui.js';
import {
    availableTopics,
    type AppHelpGates,
    type HelpAction,
    type HelpTopic,
} from '../app-help/app-help-registry.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

const ROUTES: ReadonlySet<string> = new Set(NAVIGATE_ROUTES);
const DIALOGS: ReadonlySet<string> = new Set(ASSISTANT_DIALOG_IDS);

export interface AppHelpOptions {
    gates: AppHelpGates;
    /** `PUBLIC_BASE_URL`, '' when unset. */
    publicBaseUrl?: string;
}

/**
 * The button for an action, or null when its target is not whitelisted. Only
 * internal routes from `NAVIGATE_ROUTES` and dialog ids from
 * `ASSISTANT_DIALOG_IDS` pass; there is no way to carry another URL.
 */
export function actionBlock(action: HelpAction | undefined): AssistantUiBlock | null {
    if (!action) return null;
    if (action.kind === 'navigate') {
        return ROUTES.has(action.href)
            ? { type: 'client_action', action: 'navigate', href: action.href }
            : null;
    }
    return DIALOGS.has(action.dialog)
        ? { type: 'client_action', action: 'open_dialog', dialog: action.dialog }
        : null;
}

const STOP = new Set([
    'a',
    'an',
    'the',
    'to',
    'of',
    'in',
    'on',
    'for',
    'how',
    'do',
    'i',
    'my',
    'can',
    'where',
    'is',
    'and',
    'or',
    'with',
    'wie',
    'wo',
    'ich',
    'die',
    'der',
    'das',
    'ein',
    'eine',
    'mein',
    'meine',
    'kann',
    'ist',
    'und',
]);

/** Lower-case words of a text, as 5-letter stems so "subtitle" meets "subtitles". */
function stems(text: string): string[] {
    return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
        .filter((w) => w.length > 1 && !STOP.has(w))
        .map((w) => w.slice(0, 5));
}

/**
 * The topic a free phrase ("jellyfin app", "subtitle language") names: the id
 * itself, else the one topic that shares the most words with the phrase.
 * `candidates` holds the best ties when no single topic wins.
 */
export function matchTopic(
    topics: readonly HelpTopic[],
    raw: string,
): { topic?: HelpTopic; candidates: HelpTopic[] } {
    const id = raw
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_');
    const exact = topics.find((t) => t.id === id);
    if (exact) return { topic: exact, candidates: [] };
    const wanted = new Set(stems(raw));
    if (wanted.size === 0) return { candidates: [] };
    const scored = topics
        .map((t) => {
            const have = new Set([...stems(t.id.replace(/_/g, ' ')), ...stems(t.keywords)]);
            const idStems = new Set(stems(t.id.replace(/_/g, ' ')));
            let score = 0;
            for (const w of wanted) score += idStems.has(w) ? 2 : have.has(w) ? 1 : 0;
            return { t, score };
        })
        .filter((x) => x.score > 0)
        .sort((x, y) => y.score - x.score);
    if (scored.length === 0) return { candidates: [] };
    const best = scored[0].score;
    const top = scored.filter((x) => x.score === best).map((x) => x.t);
    return top.length === 1 ? { topic: top[0], candidates: [] } : { candidates: top };
}

export function buildAppHelpTool(options: AppHelpOptions): AssistantTool<AppHelpArgs> {
    const topics = availableTopics(options.gates);
    return {
        name: ASSISTANT_TOOL_NAMES.APP_HELP,
        description:
            'App how-to: where a setting is, connecting an app. Gives steps with the exact UI labels and a button. topic: the subject in English, e.g. "jellyfin app".',
        argsSchema: appHelpArgsSchema,
        async execute(
            args: AppHelpArgs,
            ctx: AssistantToolContext,
        ): Promise<AssistantToolExecuteResult> {
            const { topic, candidates } = matchTopic(topics, args.topic);
            if (!topic) {
                return {
                    summaryForModel: JSON.stringify({
                        ok: false,
                        reason: 'unknown_topic',
                        topics: (candidates.length > 0 ? candidates : topics).map(
                            (t) => `${t.id}: ${t.summary}`,
                        ),
                        note: 'Call again with one of these ids. If none fits, say the app has no such thing; do not invent steps.',
                    }),
                };
            }
            const steps = topic.steps({
                locale: ctx.locale ?? 'en',
                username: ctx.user.username,
                publicBaseUrl: options.publicBaseUrl ?? '',
            });
            const button = actionBlock(topic.action);
            return {
                summaryForModel: JSON.stringify({
                    ok: true,
                    topic: topic.id,
                    steps,
                    button: button !== null,
                    note: 'Quote the labels exactly as written. Reply briefly in the user language; give every step only if they ask for details. Put an address in a code span.',
                }),
                ...(button ? { ui: [button] } : {}),
            };
        },
    };
}

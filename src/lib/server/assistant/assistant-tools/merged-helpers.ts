// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Small helpers shared by the merged tools.
 *
 * A merged tool is a router: it picks the former tool (now a "backend") that
 * answers this call and runs it with the unchanged context, so the access
 * scoping stays where it was, in the backend's query.
 *
 * @module server/assistant/assistant-tools/merged-helpers
 */

import { config } from '../../config.js';
import type { AssistantToolContext, AssistantToolExecuteResult } from './types.js';

const FALLBACK_MAX_RESULTS = 20;

/** The row cap for this request: `ctx.maxResults`, else the configured default. */
export function maxResults(ctx: AssistantToolContext): number {
    const configured = Number(ctx.maxResults ?? config.ASSISTANT_MAX_TOOL_RESULTS);
    if (!Number.isFinite(configured) || configured < 1) return FALLBACK_MAX_RESULTS;
    return Math.min(Math.floor(configured), 50);
}

/** `requested` (or `fallback`) limited to `ceiling` and to the request's row cap. */
export function clampLimit(
    ctx: AssistantToolContext,
    requested: number | undefined,
    fallback: number,
    ceiling: number = 50,
): number {
    return Math.max(1, Math.min(requested ?? fallback, ceiling, maxResults(ctx)));
}

/** A backend summary as an object when it is JSON, else the text itself. */
export function parseSummary(result: AssistantToolExecuteResult): unknown {
    try {
        return JSON.parse(result.summaryForModel);
    } catch {
        return result.summaryForModel;
    }
}

/** Merge the results of several backends into one result with named sections. */
export function combineResults(
    parts: Record<string, AssistantToolExecuteResult>,
): AssistantToolExecuteResult {
    const sections: Record<string, unknown> = {};
    const media = [];
    const music = [];
    for (const [name, result] of Object.entries(parts)) {
        sections[name] = parseSummary(result);
        media.push(...(result.media ?? []));
        music.push(...(result.music ?? []));
    }
    return {
        summaryForModel: JSON.stringify(sections),
        ...(media.length > 0 ? { media } : {}),
        ...(music.length > 0 ? { music } : {}),
    };
}

/** A plain "this is not available here" answer that names no data. */
export function notAvailable(note: string): AssistantToolExecuteResult {
    return { summaryForModel: JSON.stringify({ ok: false, reason: 'not_available', note }) };
}

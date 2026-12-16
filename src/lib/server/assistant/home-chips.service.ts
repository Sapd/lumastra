// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The suggestion chips under the homepage assistant box that need no model:
 * the fixed ones, and up to two filled from the user's own history.
 *
 * History chips read through the same access-scoped queries the assistant
 * tools use, so a chip never names a title the user may not see (any more).
 * A title is library data: it is reduced to one short line and must pass the
 * chip validator, or the chip is dropped.
 *
 * @module server/assistant/home-chips.service
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';
import type { HomeChip, HomeChipFixedKey } from '$lib/schemas/assistant-ui.js';
import { findMediaByConstraints } from '$lib/server/database/queries/assistant-rag.queries.js';
import { getRecentWatchedWithTitles } from '$lib/server/database/queries/user-watch-history.queries.js';
import {
    searchAccessBoundary,
    type SearchAccessContext,
} from '$lib/server/utils/search-access-context.js';
import { Logger } from '$lib/server/utils/logger';
import { analyzeViewingHistoryTool } from './assistant-tools/analyze-viewing-history.tool.js';
import type { AssistantToolContext } from './assistant-tools/types.js';
import { untrustedInline } from './assistant-tools/untrusted-text.js';
import { validateChipText } from './chip-validation.js';

const logger = Logger.for('AssistantHomeChips');

export const HOME_CHIPS_MAX = 8;
const HISTORY_CHIPS_MAX = 2;
const TITLE_MAX_CHARS = 40;
const NEW_ARRIVAL_DAYS = 7;

export interface HistoryChipArgs {
    sql: postgres.Sql;
    userId: UserId;
    accessCtx: SearchAccessContext;
}

/** A library title made safe for a chip, or null when it cannot be shown. */
function chipTitle(raw: unknown): string | null {
    const title = untrustedInline(raw, TITLE_MAX_CHARS);
    if (!title) return null;
    return validateChipText(title);
}

/** The title of the user's most recent unfinished viewing session, if any. */
async function inProgressTitle(args: HistoryChipArgs): Promise<string | null> {
    // The backend only reads sql, userId and accessCtx from its context.
    const ctx = {
        sql: args.sql,
        userId: args.userId,
        accessCtx: args.accessCtx,
    } as AssistantToolContext;
    for (const mode of ['nearly_finished', 'abandoned'] as const) {
        const result = await analyzeViewingHistoryTool.execute({ mode, limit: 1 }, ctx);
        const parsed = JSON.parse(result.summaryForModel) as {
            results?: Array<{ title?: unknown }>;
        };
        const title = chipTitle(parsed.results?.[0]?.title);
        if (title) return title;
    }
    return null;
}

/**
 * Up to two chips from the user's history. Never throws: a failing query
 * costs that chip, not the box.
 */
export async function buildHistoryChips(args: HistoryChipArgs): Promise<HomeChip[]> {
    const access = searchAccessBoundary(args.accessCtx);
    const chips: HomeChip[] = [];
    const attempt = async (build: () => Promise<HomeChip | null>): Promise<void> => {
        if (chips.length >= HISTORY_CHIPS_MAX) return;
        try {
            const chip = await build();
            if (chip) chips.push(chip);
        } catch (err) {
            logger.debug('History chip unavailable', {
                error: err instanceof Error ? err.message : String(err),
            });
        }
    };

    await attempt(async () => {
        const title = await inProgressTitle(args);
        return title ? { kind: 'history', template: 'continue', title } : null;
    });
    await attempt(async () => {
        const [last] = await getRecentWatchedWithTitles.all(args.sql, {
            userId: args.userId,
            limit: 1,
            access,
        });
        const title = chipTitle(last?.title);
        return title ? { kind: 'history', template: 'similar', title } : null;
    });
    await attempt(async () => {
        const [fresh] = await findMediaByConstraints(args.sql, {
            userId: args.userId,
            access,
            addedWithinDays: NEW_ARRIVAL_DAYS,
            sortBy: 'newest_added',
            watched: false,
            limit: 1,
        });
        return fresh ? { kind: 'history', template: 'new_this_week' } : null;
    });
    return chips;
}

/**
 * Identifies the series the user finished most recently ('' when none). The
 * AI chips are regenerated when it changes.
 */
export async function lastFinishedSeriesKey(args: HistoryChipArgs): Promise<string> {
    try {
        const rows = await getRecentWatchedWithTitles.all(args.sql, {
            userId: args.userId,
            limit: 5,
            access: searchAccessBoundary(args.accessCtx),
        });
        const series = rows.find((row) => row.media_type === 'tv');
        return series ? String(series.tmdb_id) : '';
    } catch {
        return '';
    }
}

/**
 * Display order: up to two history chips, then the AI-written ones, then the
 * fixed ones to fill, eight at most. Fixed chips for a feature the user does
 * not have (Live TV, requests) are left out.
 */
export function mixChips(
    history: readonly HomeChip[],
    ai: readonly string[],
    opts: { liveTv: boolean; requests: boolean },
): HomeChip[] {
    const fixedKeys: HomeChipFixedKey[] = ['what_to_watch', 'surprise_me'];
    if (opts.liveTv) fixedKeys.unshift('tv_tonight');
    if (opts.requests) fixedKeys.push('request_something');
    const chips: HomeChip[] = [
        ...history.slice(0, HISTORY_CHIPS_MAX),
        ...ai.map((text): HomeChip => ({ kind: 'ai', text })),
        ...fixedKeys.map((key): HomeChip => ({ kind: 'fixed', key })),
    ];
    return chips.slice(0, HOME_CHIPS_MAX);
}

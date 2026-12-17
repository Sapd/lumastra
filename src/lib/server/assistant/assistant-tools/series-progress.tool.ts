// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `series_progress`: where the user is in ONE series, answered from the data in
 * a single call: last watched episode, the next one to watch (the Next Up model,
 * resume position included), episodes left without specials, whether the series
 * is finished and when the next episode airs. An episode card with a Play
 * button is put on screen.
 *
 * It replaces the 5-8 calls the model used to spend on "where was I in X".
 *
 * @module server/assistant/assistant-tools/series-progress.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    seriesProgressArgsSchema,
    type SeriesProgressArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { searchMediaByTitle } from '../../database/queries/assistant-rag.queries.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import {
    findSeriesEpisode,
    resolveSeriesProgress,
} from '../../database/queries/series-progress.queries.js';
import { searchAccessBoundary } from '../../utils/search-access-context.js';
import {
    cardsBlock,
    continueBlock,
    progressCard,
    progressForModel,
} from '../series-progress-ui.js';
import { calendarIncludesMonitored } from '../series-calendar.js';
import { withEpisodeCardExtras } from '../episode-card-extras.js';
import { untrustedInline } from './untrusted-text.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

function notFound(note: string): AssistantToolExecuteResult {
    return { summaryForModel: JSON.stringify({ found: false, note }) };
}

export function buildSeriesProgressTool(caps: {
    /** The client renders UI blocks, so the episode card is sent. */
    ui: boolean;
    /** The caller may see the release calendar (see `BuildAssistantToolsOptions`). */
    calendar: boolean;
}): AssistantTool<SeriesProgressArgs> {
    return {
        name: ASSISTANT_TOOL_NAMES.SERIES_PROGRESS,
        description: 'ONE series: last watched, next episode, episodes left, new episodes.',
        argsSchema: seriesProgressArgsSchema,

        async execute(
            args: SeriesProgressArgs,
            ctx: AssistantToolContext,
        ): Promise<AssistantToolExecuteResult> {
            const access = searchAccessBoundary(ctx.accessCtx);

            // The model passes what it saw: a ref ("1100:series"), a bare
            // provider id ("1100") or the internal uuid. Only a uuid, or a ref
            // a tool surfaced in THIS request, is trusted; anything else falls
            // back to the title.
            let seriesId = resolveSeriesIdArg(args.seriesId, ctx.surfaced);
            if (!seriesId) {
                if (!args.series) {
                    return {
                        summaryForModel: JSON.stringify({
                            ok: false,
                            reason: 'missing_series',
                            note: 'Pass the series name.',
                        }),
                    };
                }
                const matches = await searchMediaByTitle(ctx.sql, {
                    title: args.series,
                    mediaTypes: ['tv'],
                    access,
                });
                const hit = matches.find((m) => m.media_type === 'tv') ?? matches[0];
                if (!hit?.media_id) {
                    return notFound(
                        `No accessible series matching "${untrustedInline(args.series, 80)}".`,
                    );
                }
                seriesId = hit.media_id;
            }

            const progress = await resolveSeriesProgress(ctx.sql, {
                userId: ctx.userId,
                access,
                seriesId,
                includeMonitored: calendarIncludesMonitored(access),
                calendar: caps.calendar,
            });
            if (!progress) return notFound('No accessible series found.');

            // The user named an episode (S1E20, "episode 5"): that episode is the
            // answer and the card, watched or not, skipping or not.
            let requested: { watched: boolean } | null = null;
            let requestedMissing = false;
            if (args.episode !== undefined) {
                const season = args.season ?? progress.next?.seasonNumber ?? 1;
                const found = await findSeriesEpisode(ctx.sql, {
                    userId: ctx.userId,
                    access,
                    seriesId: progress.seriesId,
                    season,
                    episode: args.episode,
                });
                if (found) {
                    const { watched, ...episode } = found;
                    progress.next = episode;
                    requested = { watched };
                } else {
                    requestedMissing = true;
                }
            }

            ctx.logger?.debug('series_progress executed', {
                started: progress.started,
                left: progress.episodesLeft,
                finished: progress.finished,
            });

            const rawCard = caps.ui ? progressCard(progress) : null;
            const [card] = rawCard
                ? await withEpisodeCardExtras(ctx.sql, ctx.userId, [rawCard])
                : [null];
            const block = card ? cardsBlock(card) : null;
            const play = caps.ui ? continueBlock(progress) : null;
            const ui = [block, play].filter((b) => b !== null);
            return {
                summaryForModel: progressForModel(progress, block !== null, {
                    requested,
                    requestedMissing,
                }),
                ...(ui.length > 0 ? { ui } : {}),
            };
        },
    };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A usable series uuid from the model's `seriesId`, or null to search by title. */
export function resolveSeriesIdArg(
    raw: string | undefined,
    surfaced: ReadonlyMap<string, AssistantMovieRow> | undefined,
): string | null {
    const value = raw?.trim();
    if (!value) return null;
    if (UUID_RE.test(value)) return value;
    const ref = /^\d+$/.test(value) ? `${value}:series` : value;
    const row = surfaced?.get(ref);
    return row?.media_type === 'tv' && row.media_id ? row.media_id : null;
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the user can pick up right now, for "what should I watch next?":
 * the series they are part-way through (the next episode) and unwatched
 * episodes that aired lately in series they follow. Same data as the
 * homepage "Continue ..." and "new episode" chips, so the assistant never
 * answers with generic top-rated titles for someone with a real history.
 *
 * Each part fails soft: a read that throws is logged and left out.
 *
 * @module server/assistant/assistant-tools/personal-next-up
 */

import {
    listSeriesFollow,
    listSeriesInProgress,
    resolveSeriesProgress,
} from '../../database/queries/series-progress.queries.js';
import { listRecentUnwatchedEpisodes } from '../../database/queries/recent-unwatched-episodes.queries.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import { searchAccessBoundary } from '../../utils/search-access-context.js';
import { getExcludedSeriesKeys } from '../../utils/excluded-series.js';
import { episodeCode, episodeRef, toEpisodeRow } from './episode-row.js';
import { untrustedInline } from './untrusted-text.js';
import type { AssistantToolContext } from './types.js';

const IN_PROGRESS_DAYS = 90;
const MAX_CONTINUE = 3;
const MAX_NEW = 3;

export interface NextUpEntry {
    ref: string;
    series: string;
    code: string;
    title?: string;
    aired?: string;
}

export interface PersonalNextUp {
    continueWatching: NextUpEntry[];
    newEpisodes: NextUpEntry[];
    /** Episode cards for both lists, continue first. */
    rows: AssistantMovieRow[];
}

function title(raw: string | null | undefined): string | undefined {
    const t = raw ? untrustedInline(raw, 120) : '';
    return t || undefined;
}

export async function loadPersonalNextUp(ctx: AssistantToolContext): Promise<PersonalNextUp> {
    const access = searchAccessBoundary(ctx.accessCtx);
    const out: PersonalNextUp = { continueWatching: [], newEpisodes: [], rows: [] };
    const seen = new Set<string>();

    try {
        const seriesIds = await listSeriesInProgress(ctx.sql, {
            userId: ctx.userId,
            access,
            maxAgeDays: IN_PROGRESS_DAYS,
            limit: MAX_CONTINUE + 2,
        });
        for (const seriesId of seriesIds) {
            if (out.continueWatching.length >= MAX_CONTINUE) break;
            const progress = await resolveSeriesProgress(ctx.sql, {
                userId: ctx.userId,
                access,
                seriesId,
                calendar: false,
            });
            const next = progress?.next;
            if (!progress || !next) continue;
            seen.add(next.id);
            out.continueWatching.push({
                ref: episodeRef(next.id),
                series: title(progress.seriesTitle) ?? '',
                code: episodeCode(next.seasonNumber, next.episodeNumber),
                title: title(next.title),
            });
            out.rows.push(
                toEpisodeRow({
                    id: next.id,
                    seriesId: progress.seriesId,
                    seriesTitle: progress.seriesTitle,
                    seriesMetaId: null,
                    seriesMetaProvider: null,
                    seasonNumber: next.seasonNumber,
                    episodeNumber: next.episodeNumber,
                    title: next.title,
                    overview: null,
                    runtimeSeconds: next.runtimeSeconds,
                    premiereDate: next.premiereDate,
                    watched: false,
                    relevanceScore: 0,
                }),
            );
        }
    } catch (err) {
        ctx.logger?.warn('next-up: in-progress read failed', {
            error: err instanceof Error ? err.message : String(err),
        });
    }

    try {
        const exclusions = ctx.accessCtx.username
            ? await getExcludedSeriesKeys(ctx.accessCtx.username)
            : null;
        const groups = await listRecentUnwatchedEpisodes(ctx.sql, {
            userId: ctx.userId,
            access,
            excludedSeriesIds: exclusions ? [...exclusions.itemIds] : [],
            maxSeries: MAX_NEW + MAX_CONTINUE,
            maxEpisodesPerSeries: 1,
        });
        // A series the user dropped (no watch in 90 days) is not one of "theirs".
        const follow = await listSeriesFollow(ctx.sql, {
            userId: ctx.userId,
            access,
            seriesIds: groups.map((g) => g.seriesId),
        }).catch(() => null);
        for (const g of groups) {
            if (out.newEpisodes.length >= MAX_NEW) break;
            if (follow?.get(g.seriesId) === 'lapsed') continue;
            const e = g.episodes[0];
            // Back catalogue that only arrived lately is not "new": it is no pick of its own.
            if (!e || !e.airedRecently || seen.has(e.id)) continue;
            out.newEpisodes.push({
                ref: episodeRef(e.id),
                series: title(g.seriesTitle) ?? '',
                code: episodeCode(e.seasonNumber, e.episodeNumber),
                title: title(e.title),
                ...(e.premiereDate ? { aired: e.premiereDate } : {}),
            });
            out.rows.push(
                toEpisodeRow({
                    id: e.id,
                    seriesId: g.seriesId,
                    seriesTitle: g.seriesTitle,
                    seriesMetaId: null,
                    seriesMetaProvider: null,
                    seasonNumber: e.seasonNumber,
                    episodeNumber: e.episodeNumber,
                    title: e.title,
                    overview: e.overview,
                    runtimeSeconds: e.runtimeSeconds,
                    premiereDate: e.premiereDate,
                    watched: false,
                    relevanceScore: 0,
                }),
            );
        }
    } catch (err) {
        ctx.logger?.warn('next-up: recent episodes read failed', {
            error: err instanceof Error ? err.message : String(err),
        });
    }
    return out;
}

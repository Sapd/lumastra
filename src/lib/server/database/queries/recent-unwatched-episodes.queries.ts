// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Episodes that are already out and that the user has not watched yet, for the
 * series the user follows: "any new episodes of my series?".
 *
 * "Follows" is the only per-user signal there is: the user has watched at least
 * one regular episode of the series. That covers series the user is CAUGHT UP
 * on, which is exactly where new episodes turn up. "New" means the episode aired
 * (`premiere_date`) or was added to the library (`library_added_at`, falling
 * back to `created_at`) within the window, and it has a playable file.
 *
 * Access: every read of library rows takes the caller's MediaAccessBoundary
 * (library group and availability on the episode, age rating on the series).
 *
 * @module queries/recent-unwatched-episodes
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';
import { buildLibraryAccessFilter } from './builders/library-access.builder.js';
import { buildAgeRatingFilter } from './builders/age-rating.builder.js';
import { deniesEverything, type MediaAccessBoundary } from './builders/media-access-boundary.js';
import { isAvailableExpr } from './availability.queries.js';

export const RECENT_EPISODES_WINDOW_DAYS = 14;
const DEFAULT_MAX_SERIES = 10;
const DEFAULT_MAX_EPISODES_PER_SERIES = 5;

export interface RecentUnwatchedEpisode {
    id: string;
    seasonNumber: number;
    episodeNumber: number;
    title: string;
    overview: string | null;
    runtimeSeconds: number | null;
    /** `YYYY-MM-DD`, when known. */
    premiereDate: string | null;
    /** `YYYY-MM-DD`: when the file came into the library. */
    addedDate: string | null;
    /**
     * Aired inside the window. False = back catalogue: it aired earlier and was
     * only added to the library recently (a re-import, a newly added season).
     */
    airedRecently: boolean;
}

export interface RecentUnwatchedSeries {
    seriesId: string;
    seriesTitle: string;
    /** Freshly aired first, then back catalogue; newest first inside each. At most `maxEpisodesPerSeries`. */
    episodes: RecentUnwatchedEpisode[];
    /** Episodes beyond the cap. */
    moreEpisodes: number;
}

export interface ListRecentUnwatchedEpisodesArgs {
    userId: UserId;
    access: MediaAccessBoundary;
    /** Series ids the user muted in the calendar (`series_excluded`); never listed. */
    excludedSeriesIds?: readonly string[];
    windowDays?: number;
    maxSeries?: number;
    maxEpisodesPerSeries?: number;
}

interface Row {
    id: string;
    series_id: string;
    series_title: string;
    season_number: number | string;
    episode_number: number | string;
    title: string | null;
    overview: string | null;
    runtime_seconds: number | null;
    premiere_date: Date | string | null;
    added_at: Date | string | null;
    aired_recently: boolean;
    series_rank: number | string;
    ep_rank: number | string;
    ep_total: number | string;
}

function isoDay(value: Date | string | null): string | null {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString().split('T')[0];
}

/**
 * Unwatched, playable episodes of the user's series that aired or arrived in
 * the last `windowDays`, grouped by series (series with the newest episode first).
 */
export async function listRecentUnwatchedEpisodes(
    sql: postgres.Sql,
    args: ListRecentUnwatchedEpisodesArgs,
): Promise<RecentUnwatchedSeries[]> {
    if (deniesEverything(args.access)) return [];
    const windowDays = args.windowDays ?? RECENT_EPISODES_WINDOW_DAYS;
    const maxSeries = args.maxSeries ?? DEFAULT_MAX_SERIES;
    const maxEpisodes = args.maxEpisodesPerSeries ?? DEFAULT_MAX_EPISODES_PER_SERIES;
    const excluded = [...(args.excludedSeriesIds ?? [])];

    const rows = await sql<Row[]>`
        WITH candidates AS (
            SELECT ep.id,
                   series.id AS series_id,
                   series.title AS series_title,
                   ep.season_number,
                   ep.episode_number,
                   ep.title,
                   ep.overview,
                   ep.runtime_seconds,
                   ep.premiere_date,
                   COALESCE(ep.library_added_at, ep.created_at) AS added_at,
                   COALESCE(ep.premiere_date >= (CURRENT_DATE - ${windowDays}::int)
                            AND ep.premiere_date <= CURRENT_DATE, false) AS aired_recently,
                   GREATEST(
                       COALESCE(ep.premiere_date::timestamptz, 'epoch'::timestamptz),
                       COALESCE(ep.library_added_at, ep.created_at, 'epoch'::timestamptz)
                   ) AS newest_at
            FROM media_items ep
            JOIN media_items season ON season.id = ep.parent_id AND season.media_type = 'season'
            JOIN media_items series ON series.id = season.parent_id
                                   AND series.media_type = 'tv' AND series.status = 'active'
            WHERE ep.media_type = 'episode'
              AND ep.status = 'active'
              AND ep.is_dismissed = false
              AND ep.season_number > 0
              AND ${isAvailableExpr(sql, sql`ep.id`)}
              ${buildLibraryAccessFilter(sql, args.access.library, 'ep')}
              ${buildAgeRatingFilter(sql, args.access.age, 'series')}
              AND series.id <> ALL(${sql.array(excluded)}::uuid[])
              AND (
                  (ep.premiere_date >= (CURRENT_DATE - ${windowDays}::int)
                   AND ep.premiere_date <= CURRENT_DATE)
                  OR COALESCE(ep.library_added_at, ep.created_at)
                         >= NOW() - make_interval(days => ${windowDays}::int)
              )
              AND NOT EXISTS (
                  SELECT 1 FROM user_media_state w
                  WHERE w.user_id = ${args.userId}::uuid AND w.media_id = ep.id
                    AND w.is_watched = true
              )
              AND EXISTS (
                  SELECT 1
                  FROM media_items other_season
                  JOIN media_items other_ep ON other_ep.parent_id = other_season.id
                                           AND other_ep.media_type = 'episode'
                                           AND other_ep.season_number > 0
                  JOIN user_media_state ums ON ums.media_id = other_ep.id
                                           AND ums.user_id = ${args.userId}::uuid
                                           AND ums.is_watched = true
                  WHERE other_season.parent_id = series.id
                    AND other_season.media_type = 'season'
              )
        ),
        with_series_newest AS (
            SELECT c.*,
                   MAX(c.newest_at) OVER (PARTITION BY c.series_id) AS series_newest_at,
                   -- Latest air date among the freshly aired episodes (NULL when the
                   -- series only has back catalogue): freshly aired series go first.
                   MAX(CASE WHEN c.aired_recently THEN c.premiere_date END)
                       OVER (PARTITION BY c.series_id) AS series_aired_at
            FROM candidates c
        ),
        ranked AS (
            SELECT c.*,
                   ROW_NUMBER() OVER (
                       PARTITION BY c.series_id
                       ORDER BY c.aired_recently DESC, c.newest_at DESC,
                                c.season_number DESC, c.episode_number DESC
                   ) AS ep_rank,
                   COUNT(*) OVER (PARTITION BY c.series_id) AS ep_total,
                   DENSE_RANK() OVER (
                       ORDER BY c.series_aired_at DESC NULLS LAST, c.series_newest_at DESC, c.series_id
                   ) AS series_rank
            FROM with_series_newest c
        )
        SELECT id, series_id, series_title, season_number, episode_number, title, overview,
               runtime_seconds, premiere_date, added_at, aired_recently, series_rank, ep_rank, ep_total
        FROM ranked
        WHERE series_rank <= ${maxSeries}::int AND ep_rank <= ${maxEpisodes}::int
        ORDER BY series_rank, ep_rank
    `;

    const bySeries = new Map<string, RecentUnwatchedSeries>();
    for (const row of rows) {
        let group = bySeries.get(row.series_id);
        if (!group) {
            group = {
                seriesId: row.series_id,
                seriesTitle: row.series_title,
                episodes: [],
                moreEpisodes: Math.max(0, Number(row.ep_total) - maxEpisodes),
            };
            bySeries.set(row.series_id, group);
        }
        group.episodes.push({
            id: row.id,
            seasonNumber: Number(row.season_number),
            episodeNumber: Number(row.episode_number),
            title: row.title ?? '',
            overview: row.overview,
            runtimeSeconds: row.runtime_seconds != null ? Number(row.runtime_seconds) : null,
            premiereDate: isoDay(row.premiere_date),
            addedDate: isoDay(row.added_at),
            airedRecently: row.aired_recently === true,
        });
    }
    return [...bySeries.values()];
}

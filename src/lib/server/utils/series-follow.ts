// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How closely a user follows a series, from their own watch history. Pure: the
 * numbers come from `listSeriesFollowStats` (series-progress.queries.ts).
 *
 * - `regular`: watches it on air: watched within 30 days, caught up (at most
 *   one recent aired episode unwatched), a median of 7 days or less between air
 *   and watch, and at least two recent episodes watched.
 * - `lapsed`: nothing watched for 90 days (or never).
 * - `casual`: everything else.
 *
 * @module utils/series-follow
 */

export type SeriesFollow = 'regular' | 'lapsed' | 'casual';

/** Only episodes aired within this many days count towards the signal. */
export const FOLLOW_WINDOW_DAYS = 180;
export const REGULAR_WATCHED_WITHIN_DAYS = 30;
export const REGULAR_MAX_UNWATCHED = 1;
export const REGULAR_MAX_MEDIAN_LAG_DAYS = 7;
export const REGULAR_MIN_WATCHED = 2;
export const LAPSED_AFTER_DAYS = 90;

export interface SeriesFollowStats {
    /** Aired regular-season episodes within the window. */
    recentAired: number;
    /** Of those, how many the user watched. */
    recentWatched: number;
    /** Median days (fractional) from air to watch over the watched ones; null when none. */
    medianLagDays: number | null;
    /** Last watch of any regular episode of the series; null when never. */
    lastWatchedAt: Date | null;
}

const MS_PER_DAY = 86_400_000;

export function classifySeriesFollow(
    stats: SeriesFollowStats | undefined,
    now: Date,
): SeriesFollow {
    if (!stats?.lastWatchedAt) return 'lapsed';
    const idleDays = (now.getTime() - stats.lastWatchedAt.getTime()) / MS_PER_DAY;
    if (
        idleDays <= REGULAR_WATCHED_WITHIN_DAYS &&
        stats.recentAired - stats.recentWatched <= REGULAR_MAX_UNWATCHED &&
        stats.medianLagDays !== null &&
        stats.medianLagDays <= REGULAR_MAX_MEDIAN_LAG_DAYS &&
        stats.recentWatched >= REGULAR_MIN_WATCHED
    ) {
        return 'regular';
    }
    return idleDays > LAPSED_AFTER_DAYS ? 'lapsed' : 'casual';
}

/** Stable sort key: regular first, lapsed last, casual (and unknown) between. */
export function followRank(follow: SeriesFollow | undefined): number {
    return follow === 'regular' ? 0 : follow === 'lapsed' ? 2 : 1;
}

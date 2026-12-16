// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * "What comes out for me": the calendar rows of the series a user follows,
 * read through the caller's access boundary and the user's own calendar mutes,
 * and the pieces built from them without a model: the day in words, the list
 * block of the "this week" chip and the names of the greeting hook.
 *
 * @module server/assistant/release-week
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';
import * as m from '$lib/paraglide/messages.js';
import { AssistantUiBlockSchema, type AssistantUiBlock } from '$lib/schemas/assistant-ui.js';
import {
    listWatchedSeriesReleases,
    type WatchedSeriesRelease,
} from '$lib/server/database/queries/series-progress.queries.js';
import {
    searchAccessBoundary,
    type SearchAccessContext,
} from '$lib/server/utils/search-access-context.js';
import { localDayAsUtcMidnight } from '$lib/server/utils/local-day.js';
import { getExcludedSeriesKeys } from '$lib/server/utils/excluded-series.js';
import { calendarIncludesMonitored } from './assistant-tools/series-progress.tool.js';
import { untrustedInline } from './assistant-tools/untrusted-text.js';
import { shortEpisodeCode } from './series-progress-ui.js';

export type ReleaseLocale = 'en' | 'de';

const MS_PER_DAY = 86_400_000;
const SERIES_TITLE_MAX = 120;
const EPISODE_TITLE_MAX = 120;
/** Rows of the list block (the schema's limit). */
export const RELEASES_LIST_MAX = 12;

export function releaseLocale(locale: string | undefined): ReleaseLocale {
    return locale?.toLowerCase().startsWith('de') ? 'de' : 'en';
}

/** Whole local days from today to a `YYYY-MM-DD` day (negative: past). */
export function dayOffset(date: string, now: Date): number {
    const today = localDayAsUtcMidnight(now).getTime();
    const day = new Date(`${date}T00:00:00.000Z`).getTime();
    return Math.round((day - today) / MS_PER_DAY);
}

/**
 * "yesterday", "today", "tomorrow", a weekday name within a week, else a short
 * date, for a `YYYY-MM-DD` day counted against the server's local day.
 */
export function relativeDayText(date: string, now: Date, locale: ReleaseLocale): string {
    const diff = dayOffset(date, now);
    if (diff === 0) return m.home_assistant_when_today({}, { locale });
    if (diff === 1) return m.home_assistant_when_tomorrow({}, { locale });
    if (diff === -1) return m.home_assistant_when_yesterday({}, { locale });
    const day = new Date(`${date}T00:00:00.000Z`);
    const options: Intl.DateTimeFormatOptions =
        Math.abs(diff) < 7
            ? { weekday: 'long', timeZone: 'UTC' }
            : { day: 'numeric', month: 'numeric', timeZone: 'UTC' };
    return new Intl.DateTimeFormat(locale, options).format(day);
}

export interface LoadReleasesArgs {
    sql: postgres.Sql;
    userId: UserId;
    accessCtx: SearchAccessContext;
    daysAhead: number;
    daysBack: number;
    watchedWithinDays: number;
    limit: number;
    now?: Date;
}

/**
 * The followed series' episodes in the window, with the access boundary, the
 * age filter and the user's calendar mutes applied. Throws like the query does;
 * callers decide what a failure costs.
 */
export async function loadWatchedReleases(args: LoadReleasesArgs): Promise<WatchedSeriesRelease[]> {
    const access = searchAccessBoundary(args.accessCtx);
    const exclusions = args.accessCtx.username
        ? await getExcludedSeriesKeys(args.accessCtx.username)
        : null;
    return listWatchedSeriesReleases(args.sql, {
        userId: args.userId,
        access,
        daysAhead: args.daysAhead,
        daysBack: args.daysBack,
        watchedWithinDays: args.watchedWithinDays,
        exclusions,
        includeMonitored: calendarIncludesMonitored(access),
        limit: args.limit,
        now: args.now,
    });
}

/** "Series S2E9", the name the greeting and the list use; null without a usable series title. */
export function releaseName(release: WatchedSeriesRelease): string | null {
    const series = untrustedInline(release.seriesTitle, SERIES_TITLE_MAX);
    if (!series) return null;
    if (release.seasonNumber === null || release.episodeNumber === null) return series;
    return `${series} ${shortEpisodeCode(release.seasonNumber, release.episodeNumber)}`;
}

/**
 * The list block: one entry per episode, soonest first, with the day in words
 * and a Play link when the file is in the library. Null when nothing passes
 * the schema.
 */
export function buildReleasesBlock(
    releases: readonly WatchedSeriesRelease[],
    now: Date,
    locale: ReleaseLocale,
): AssistantUiBlock | null {
    const items = releases.flatMap((release) => {
        const series = untrustedInline(release.seriesTitle, SERIES_TITLE_MAX);
        if (!series || release.seasonNumber === null || release.episodeNumber === null) return [];
        const title = release.title ? untrustedInline(release.title, EPISODE_TITLE_MAX) : '';
        return [
            {
                series,
                episode: shortEpisodeCode(release.seasonNumber, release.episodeNumber),
                ...(title ? { title } : {}),
                day: relativeDayText(release.date, now, locale),
                date: release.date,
                ...(release.available && release.episodeId
                    ? { href: `/watch/${release.episodeId}` }
                    : {}),
            },
        ];
    });
    if (items.length === 0) return null;
    const parsed = AssistantUiBlockSchema.safeParse({
        type: 'releases',
        items: items.slice(0, RELEASES_LIST_MAX),
    });
    return parsed.success ? parsed.data : null;
}

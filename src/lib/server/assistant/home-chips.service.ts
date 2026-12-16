// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The suggestion chips under the homepage assistant box that need no model:
 * the fixed ones, up to two filled from the user's own history, and up to two
 * that are already answered ("continue <series> · S5E10", "<series>: new
 * episode Friday").
 *
 * Answered chips carry the card and the sentence the server built from
 * `resolveSeriesProgress`, in the request locale; clicking one shows them
 * without a model call.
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
import * as m from '$lib/paraglide/messages.js';
import {
    HomeResolvedChipSchema,
    type HomeChip,
    type HomeChipFixedKey,
} from '$lib/schemas/assistant-ui.js';
import { findMediaByConstraints } from '$lib/server/database/queries/assistant-rag.queries.js';
import { getRecentWatchedWithTitles } from '$lib/server/database/queries/user-watch-history.queries.js';
import {
    searchAccessBoundary,
    type SearchAccessContext,
} from '$lib/server/utils/search-access-context.js';
import { Logger } from '$lib/server/utils/logger';
import { localDayAsUtcMidnight } from '$lib/server/utils/local-day.js';
import {
    listRecentlyWatchedSeriesAiringSoon,
    listSeriesInProgress,
    resolveSeriesProgress,
} from '$lib/server/database/queries/series-progress.queries.js';
import { getExcludedSeriesKeys } from '$lib/server/utils/excluded-series.js';
import { hasExclusions, isCatalogItemExcluded } from '$lib/server/utils/excluded-series-match.js';
import { calendarIncludesMonitored } from './assistant-tools/series-progress.tool.js';
import { untrustedInline } from './assistant-tools/untrusted-text.js';
import { validateChipText } from './chip-validation.js';
import {
    buildAiringCard,
    cardsBlock,
    progressCard,
    shortEpisodeCode,
} from './series-progress-ui.js';

const logger = Logger.for('AssistantHomeChips');

export const HOME_CHIPS_MAX = 8;
/** Text chips from history ("something like …", "what's new"). */
const HISTORY_CHIPS_MAX = 2;
/** Answered chips ("continue …", "new episode …"). */
const RESOLVED_CHIPS_MAX = 2;
const TITLE_MAX_CHARS = 40;
const NEW_ARRIVAL_DAYS = 7;
/** A series counts as "in progress" when something was watched this recently. */
const IN_PROGRESS_DAYS = 90;
/** Series watched this recently get a chip when a new episode is announced. */
const RECENTLY_WATCHED_DAYS = 30;
const AIRING_SOON_DAYS = 7;
const MS_PER_DAY = 86_400_000;
/** Candidates tried before giving up on one answered chip. */
const RESOLVE_CANDIDATES = 3;

export interface HistoryChipArgs {
    sql: postgres.Sql;
    userId: UserId;
    accessCtx: SearchAccessContext;
    /** Request locale; the answered chips are written in it. Default English. */
    locale?: string;
    /** The clock, for tests. */
    now?: Date;
}

type ChipLocale = 'en' | 'de';

function chipLocale(locale: string | undefined): ChipLocale {
    return locale?.toLowerCase().startsWith('de') ? 'de' : 'en';
}

/** A library title made safe for a chip, or null when it cannot be shown. */
function chipTitle(raw: unknown): string | null {
    const title = untrustedInline(raw, TITLE_MAX_CHARS);
    if (!title) return null;
    return validateChipText(title);
}

/** "today", "tomorrow", a weekday name, or a short date, for a `YYYY-MM-DD` day. */
function whenText(date: string, now: Date, locale: ChipLocale): string {
    const today = localDayAsUtcMidnight(now).getTime();
    const day = new Date(`${date}T00:00:00.000Z`).getTime();
    const diff = Math.round((day - today) / MS_PER_DAY);
    if (diff <= 0) return m.home_assistant_when_today({}, { locale });
    if (diff === 1) return m.home_assistant_when_tomorrow({}, { locale });
    const options: Intl.DateTimeFormatOptions =
        diff < 7
            ? { weekday: 'long', timeZone: 'UTC' }
            : { day: 'numeric', month: 'numeric', timeZone: 'UTC' };
    return new Intl.DateTimeFormat(locale, options).format(new Date(day));
}

/** The chip, or null when it does not pass the schema (blocks included). */
function resolvedChip(
    text: string,
    answer: string,
    card: ReturnType<typeof progressCard>,
): HomeChip | null {
    if (!card) return null;
    const block = cardsBlock(card);
    if (!block) return null;
    const parsed = HomeResolvedChipSchema.safeParse({
        kind: 'resolved',
        text,
        answer,
        ui: [block],
    });
    return parsed.success ? parsed.data : null;
}

/** "Continue <series> · S5E10": the in-progress series, answered from its data. */
async function continueChip(args: HistoryChipArgs, locale: ChipLocale): Promise<HomeChip | null> {
    const access = searchAccessBoundary(args.accessCtx);
    const seriesIds = await listSeriesInProgress(args.sql, {
        userId: args.userId,
        access,
        maxAgeDays: IN_PROGRESS_DAYS,
        limit: RESOLVE_CANDIDATES,
    });
    for (const seriesId of seriesIds) {
        const progress = await resolveSeriesProgress(args.sql, {
            userId: args.userId,
            access,
            seriesId,
            // The card is the next episode; the calendar is not needed.
            calendar: false,
        });
        const next = progress?.next;
        if (!progress || !next) continue;
        const title = chipTitle(progress.seriesTitle);
        if (!title) continue;
        const episode = shortEpisodeCode(next.seasonNumber, next.episodeNumber);
        const episodeTitle = validateChipText(next.title);
        const answer = episodeTitle
            ? m.home_assistant_answer_continue({ episode, title: episodeTitle }, { locale })
            : m.home_assistant_answer_continue_untitled({ episode }, { locale });
        const chip = resolvedChip(
            m.home_assistant_chip_continue_episode({ title, episode }, { locale }),
            answer,
            progressCard(progress),
        );
        if (chip) return chip;
    }
    return null;
}

/** "<series>: new episode Friday": a lately watched series with an episode announced soon. */
async function newEpisodeChip(args: HistoryChipArgs, locale: ChipLocale): Promise<HomeChip | null> {
    const access = searchAccessBoundary(args.accessCtx);
    const now = args.now ?? new Date();
    const includeMonitored = calendarIncludesMonitored(access);
    const soon = await listRecentlyWatchedSeriesAiringSoon(args.sql, {
        userId: args.userId,
        access,
        withinDays: AIRING_SOON_DAYS,
        watchedWithinDays: RECENTLY_WATCHED_DAYS,
        includeMonitored,
        now,
    });
    // The user's own "hide this series from my calendar" applies to a chip nobody asked for.
    const exclusions = args.accessCtx.username
        ? await getExcludedSeriesKeys(args.accessCtx.username)
        : null;
    let tried = 0;
    for (const { seriesId } of soon) {
        if (
            exclusions &&
            hasExclusions(exclusions) &&
            isCatalogItemExcluded(exclusions, seriesId)
        ) {
            continue;
        }
        if (tried++ >= RESOLVE_CANDIDATES) break;
        const progress = await resolveSeriesProgress(args.sql, {
            userId: args.userId,
            access,
            seriesId,
            includeMonitored,
            now,
        });
        const airing = progress?.nextAiring;
        if (!progress || !airing || airing.seasonNumber === null || airing.episodeNumber === null) {
            continue;
        }
        const title = chipTitle(progress.seriesTitle);
        if (!title) continue;
        const episode = shortEpisodeCode(airing.seasonNumber, airing.episodeNumber);
        const when = whenText(airing.date, now, locale);
        const series = title;
        const answer = airing.available
            ? m.home_assistant_answer_new_episode_available({ series, episode }, { locale })
            : m.home_assistant_answer_new_episode({ series, episode, when }, { locale });
        const chip = resolvedChip(
            m.home_assistant_chip_new_episode({ title, when }, { locale }),
            answer,
            buildAiringCard(progress.seriesId, progress.seriesTitle, airing),
        );
        if (chip) return chip;
    }
    return null;
}

/**
 * The answered chips first (continue, new episode), then up to two text chips
 * from the user's history. Never throws: a failing query costs that chip, not
 * the box.
 */
export async function buildHistoryChips(args: HistoryChipArgs): Promise<HomeChip[]> {
    const access = searchAccessBoundary(args.accessCtx);
    const locale = chipLocale(args.locale);
    const quiet = async (build: () => Promise<HomeChip | null>): Promise<HomeChip | null> => {
        try {
            return await build();
        } catch (err) {
            logger.debug('History chip unavailable', {
                error: err instanceof Error ? err.message : String(err),
            });
            return null;
        }
    };

    const answered = (
        await Promise.all([
            quiet(() => continueChip(args, locale)),
            quiet(() => newEpisodeChip(args, locale)),
        ])
    )
        .filter((chip): chip is HomeChip => chip !== null)
        .slice(0, RESOLVED_CHIPS_MAX);

    const chips: HomeChip[] = [];
    const attempt = async (build: () => Promise<HomeChip | null>): Promise<void> => {
        if (chips.length >= HISTORY_CHIPS_MAX) return;
        const chip = await quiet(build);
        if (chip) chips.push(chip);
    };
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
    return [...answered, ...chips];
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
 * Display order: the answered chips (two at most), then up to two history
 * chips, then the AI-written ones, then the fixed ones to fill, eight at most. Fixed chips for a feature the user does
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
        ...history.filter((chip) => chip.kind === 'resolved').slice(0, RESOLVED_CHIPS_MAX),
        ...history.filter((chip) => chip.kind !== 'resolved').slice(0, HISTORY_CHIPS_MAX),
        ...ai.map((text): HomeChip => ({ kind: 'ai', text })),
        ...fixedKeys.map((key): HomeChip => ({ kind: 'fixed', key })),
    ];
    return chips.slice(0, HOME_CHIPS_MAX);
}

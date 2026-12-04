// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Year in review ("Wrapped"): composes the personal-stats queries for one
 * calendar year into the cards the popup shows. Video only.
 */

import {
    personalStatsService,
    type YearHighlightPerson,
    type YearHighlightTitle,
    type YearJourneyCandidate,
} from './personal-stats.service.js';
import type { MediaAccessBoundary } from '../database/queries/builders/media-access-boundary.js';
import type { UserId } from '$lib/shared/user-id.js';
import { entityImageUrl, type ApiSurface } from '$lib/shared/api-urls.js';
import {
    YEAR_IN_REVIEW_MIN_SECONDS,
    YEAR_IN_REVIEW_MIN_TITLES,
} from '$lib/shared/year-in-review.js';
import type {
    YearInReview,
    YearInReviewJourneyStep,
    YearInReviewPerson,
    YearInReviewTitle,
} from '$lib/schemas/year-in-review.js';
import type { TopTitleItem } from '$lib/schemas/personal-stats-types.js';

/** A month only joins the journey with at least this much of its leader… */
const JOURNEY_MONTH_MAX_THRESHOLD_SECONDS = 3 * 3600;

function posterHref(surface: ApiSurface, id: string): string {
    return entityImageUrl(id, 'poster', surface);
}

/**
 * The journey: each month's leading title, in order, with back-to-back months of
 * the same title merged ("Breaking Bad, Jul–Aug"). A month counts only when its
 * leader got real time: 3 h, or a 24th of the year's total for light viewers,
 * so a month with one stray episode does not become a step.
 * `candidates` are ordered by month, best first (getYearJourneyCandidates).
 */
export function buildJourney(
    candidates: YearJourneyCandidate[],
    surface: ApiSurface,
): YearInReviewJourneyStep[] {
    const leaders = new Map<number, YearJourneyCandidate>();
    const monthTotals = new Map<number, number>();
    for (const c of candidates) {
        if (!leaders.has(c.month)) leaders.set(c.month, c);
        monthTotals.set(c.month, c.monthSeconds);
    }
    const yearSeconds = [...monthTotals.values()].reduce((a, b) => a + b, 0);
    const threshold = Math.min(JOURNEY_MONTH_MAX_THRESHOLD_SECONDS, yearSeconds / 24);

    const steps: (YearInReviewJourneyStep & { seconds: number })[] = [];
    for (const month of [...leaders.keys()].sort((a, b) => a - b)) {
        const lead = leaders.get(month)!;
        if (lead.seconds < threshold) continue;
        const last = steps[steps.length - 1];
        // Only back-to-back months merge: Mar and Jun of one show with a quiet
        // Apr–May between them are two steps, not one "Mar – Jun" run.
        if (last && last.title.id === lead.internalId && month === last.toMonth + 1) {
            last.toMonth = month;
            last.seconds += lead.seconds;
            last.title.watchTimeMs = Math.round(last.seconds * 1000);
            continue;
        }
        steps.push({
            fromMonth: month,
            toMonth: month,
            seconds: lead.seconds,
            title: {
                id: lead.internalId,
                mediaType: lead.mediaType,
                title: lead.title,
                images: { poster: { href: posterHref(surface, lead.internalId) } },
                watchTimeMs: Math.round(lead.seconds * 1000),
            },
        });
    }
    return steps.map(({ seconds: _seconds, ...step }) => step);
}

/** The decade card needs at least this many titles with a release year. */
const DECADES_MIN_TITLES = 3;

function highlightTitle(t: YearHighlightTitle, surface: ApiSurface): YearInReviewTitle {
    return {
        id: t.internalId,
        mediaType: t.mediaType,
        title: t.title,
        year: t.year,
        images: { poster: { href: posterHref(surface, t.internalId) } },
        watchTimeMs: Math.round(t.seconds * 1000),
    };
}

function person(
    p: YearHighlightPerson | undefined,
    surface: ApiSurface,
): YearInReviewPerson | undefined {
    if (!p) return undefined;
    return {
        name: p.name,
        titleCount: p.titles.length,
        titles: p.titles.slice(0, 4).map((t) => highlightTitle(t, surface)),
    };
}

/**
 * Watch time by release decade, with the oldest and newest title. Shares are
 * of all the year's watch time (as the card says), rounded to whole percent
 * and at least 1 for a decade that was watched at all; undefined with fewer
 * than DECADES_MIN_TITLES dated titles (one film does not make a decade "yours").
 */
export function buildDecades(
    titles: YearHighlightTitle[],
    surface: ApiSurface,
): YearInReview['decades'] {
    const dated = titles.filter((t): t is YearHighlightTitle & { year: number } => !!t.year);
    if (dated.length < DECADES_MIN_TITLES) return undefined;
    if (dated.reduce((sum, t) => sum + t.seconds, 0) <= 0) return undefined;
    const total = titles.reduce((sum, t) => sum + t.seconds, 0);
    const perDecade = new Map<number, number>();
    for (const t of dated) {
        const decade = Math.floor(t.year / 10) * 10;
        perDecade.set(decade, (perDecade.get(decade) ?? 0) + t.seconds);
    }
    const shares = [...perDecade.entries()]
        .sort(([a], [b]) => a - b)
        .map(([decade, seconds]) => ({
            decade,
            percentage: seconds > 0 ? Math.max(1, Math.round((seconds / total) * 100)) : 0,
        }));
    let topDecade = shares[0].decade;
    let topSeconds = -1;
    for (const [decade, seconds] of perDecade) {
        if (seconds > topSeconds || (seconds === topSeconds && decade > topDecade)) {
            topDecade = decade;
            topSeconds = seconds;
        }
    }
    // Oldest/newest by release year; equal years go to the more watched title.
    const oldest = [...dated].sort((a, b) => a.year - b.year || b.seconds - a.seconds)[0];
    const newest = [...dated].sort((a, b) => b.year - a.year || b.seconds - a.seconds)[0];
    // One release year throughout: there is no span to show.
    const span = oldest.year < newest.year;
    return {
        shares,
        topDecade,
        oldest: span ? highlightTitle(oldest, surface) : undefined,
        newest: span ? highlightTitle(newest, surface) : undefined,
    };
}

function toTitle(item: TopTitleItem, surface: ApiSurface): YearInReviewTitle | null {
    if (!item.internalId) return null;
    return {
        id: item.internalId,
        mediaType: item.mediaType,
        title: item.title,
        year: item.year,
        images: { poster: { href: posterHref(surface, item.internalId) } },
        watchTimeMs: Math.round(item.totalWatchSeconds * 1000),
        episodesWatched: item.mediaType === 'series' ? item.episodesWatched : undefined,
        timesFinished: item.mediaType === 'movie' ? item.finishedCount : undefined,
    };
}

/**
 * The year in review for one user, or null when the year has too little
 * viewing to say anything (YEAR_IN_REVIEW_MIN_SECONDS / _MIN_TITLES).
 */
export async function buildYearInReview(
    userId: UserId,
    year: number,
    access: MediaAccessBoundary,
    surface: ApiSurface,
): Promise<YearInReview | null> {
    // Every number comes from the year's visible video titles: a hidden title
    // or an album must neither show up nor tip a total (getYearHighlights).
    const highlights = await personalStatsService.getYearHighlights(userId, year, access);
    const { totals, rhythm } = highlights;
    const titlesWatched = totals.movies + totals.episodes;
    if (totals.seconds < YEAR_IN_REVIEW_MIN_SECONDS || titlesWatched < YEAR_IN_REVIEW_MIN_TITLES) {
        return null;
    }

    const period = `year:${year}` as const;
    const [top, genres, candidates] = await Promise.all([
        personalStatsService.getTopTitles(userId, period, access),
        personalStatsService.getGenreStats(userId, period),
        personalStatsService.getYearJourneyCandidates(userId, year, access),
    ]);

    const titles = (items: TopTitleItem[], n: number): YearInReviewTitle[] =>
        items
            .map((i) => toTitle(i, surface))
            .filter((t): t is YearInReviewTitle => t !== null)
            .slice(0, n);

    return {
        year,
        watchTimeMs: Math.round(totals.seconds * 1000),
        titlesWatched,
        moviesWatched: totals.movies,
        episodesWatched: totals.episodes,
        topShows: titles(top.shows, 5),
        topMovies: titles(top.movies, 3),
        journey: buildJourney(candidates, surface),
        topGenres: genres.genres
            .slice(0, 3)
            .map((g) => ({ name: g.genreName, genreId: g.genreId, percentage: g.percentage })),
        peakWeekday: rhythm.peakWeekday,
        peakHour: rhythm.peakHour,
        typicalWindow: rhythm.window,
        longestStreakDays: rhythm.longestStreakDays,
        bingeDays: rhythm.bingeDays,
        bingeRecord: highlights.binge
            ? {
                  title: highlightTitle(highlights.binge.show, surface),
                  episodes: highlights.binge.episodes,
                  date: highlights.binge.date,
              }
            : undefined,
        finishedShows:
            highlights.finished.length > 0
                ? {
                      count: highlights.finished.length,
                      titles: highlights.finished
                          .slice(0, 6)
                          .map((t) => highlightTitle(t, surface)),
                  }
                : undefined,
        abandonedShows: highlights.abandoned.slice(0, 3).map((a) => ({
            title: highlightTitle(a.show, surface),
            episodesWatched: a.watched,
            episodesTotal: a.total,
        })),
        favoriteActor: person(highlights.actor, surface),
        favoriteDirector: person(highlights.director, surface),
        decades: buildDecades(highlights.titles, surface),
    };
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi } from 'vitest';

const stats = vi.hoisted(() => ({
    getYearHighlights: vi.fn(),
    getTopTitles: vi.fn(),
    getGenreStats: vi.fn(),
    getYearJourneyCandidates: vi.fn(),
}));
vi.mock('./personal-stats.service.js', () => ({ personalStatsService: stats }));

import { buildDecades, buildJourney, buildYearInReview } from './year-in-review.service.js';
import type {
    YearHighlights,
    YearHighlightTitle,
    YearJourneyCandidate,
} from './personal-stats.service.js';
import type { UserId } from '$lib/shared/user-id.js';
import type { MediaAccessBoundary } from '../database/queries/builders/media-access-boundary.js';

const H = 3600;

function c(
    month: number,
    id: string,
    hours: number,
    monthHours = hours,
    mediaType: 'movie' | 'series' = 'series',
): YearJourneyCandidate {
    return {
        month,
        internalId: id,
        title: id.toUpperCase(),
        mediaType,
        seconds: hours * H,
        monthSeconds: monthHours * H,
    };
}

describe('buildJourney', () => {
    it('takes each month leader and merges a run of the same title', () => {
        const steps = buildJourney(
            [
                c(7, 'bb', 15, 20),
                c(7, 'x', 5, 20),
                c(8, 'bb', 6),
                c(10, 'sp', 10),
                c(11, 'tng', 13),
            ],
            'internal',
        );
        expect(steps.map((s) => [s.fromMonth, s.toMonth, s.title.id])).toEqual([
            [7, 8, 'bb'],
            [10, 10, 'sp'],
            [11, 11, 'tng'],
        ]);
        expect(steps[0].title.watchTimeMs).toBe(21 * H * 1000);
        expect(steps[0].title.images.poster.href).toBe('/api/media/bb/images/poster');
    });

    it('drops a month whose leader got less than 3 h in a heavy year', () => {
        const steps = buildJourney([c(1, 'a', 70), c(2, 'b', 2.9), c(3, 'c', 3)], 'v1');
        expect(steps.map((s) => s.title.id)).toEqual(['a', 'c']);
    });

    it('lowers the bar to a 24th of the year for light viewers', () => {
        // 12 h in the year: the bar is 0.5 h, so 0.6 h counts and 0.4 h does not.
        const steps = buildJourney([c(1, 'a', 6), c(2, 'b', 0.6, 3), c(3, 'c', 0.4, 3)], 'v1');
        expect(steps.map((s) => s.title.id)).toEqual(['a', 'b']);
    });

    it('does not merge one title across a gap', () => {
        // Mar and Jun of the same show, nothing above the bar in Apr–May.
        const steps = buildJourney([c(3, 'bb', 10), c(4, 'x', 0.1), c(6, 'bb', 10)], 'v1');
        expect(steps.map((s) => [s.fromMonth, s.toMonth, s.title.id])).toEqual([
            [3, 3, 'bb'],
            [6, 6, 'bb'],
        ]);
        expect(steps[0].title.watchTimeMs).toBe(10 * H * 1000);
    });

    it('is empty without candidates', () => {
        expect(buildJourney([], 'v1')).toEqual([]);
    });
});

describe('buildDecades', () => {
    const t = (id: string, year: number | undefined, hours: number): YearHighlightTitle => ({
        internalId: id,
        title: id,
        mediaType: 'movie',
        year,
        seconds: hours * H,
    });

    it('shares watch time by decade and names the oldest and newest title', () => {
        const d = buildDecades(
            [t('a', 1994, 6), t('b', 1999, 2), t('c', 2023, 2), t('d', 1955, 0.5), t('e', 2023, 4)],
            'v1',
        );
        expect(d?.shares).toEqual([
            { decade: 1950, percentage: 3 },
            { decade: 1990, percentage: 55 },
            { decade: 2020, percentage: 41 },
        ]);
        expect(d?.topDecade).toBe(1990);
        expect(d?.oldest?.title).toBe('d');
        // Two 2023 titles: the more watched one is "newest".
        expect(d?.newest?.title).toBe('e');
    });

    it('leaves out oldest and newest when every title shares one year', () => {
        const d = buildDecades([t('a', 1999, 1), t('b', 1999, 2), t('c', 1999, 3)], 'v1');
        expect(d?.topDecade).toBe(1990);
        expect(d?.oldest).toBeUndefined();
        expect(d?.newest).toBeUndefined();
    });

    it('gives a tie to the newer decade', () => {
        const d = buildDecades([t('a', 1985, 2), t('b', 1995, 2), t('c', 2005, 2)], 'v1');
        expect(d?.topDecade).toBe(2000);
    });

    it('shares the whole year, undated titles included, and never shows 0 %', () => {
        const d = buildDecades(
            [
                t('a', 1994, 2),
                t('b', 2001, 2),
                t('c', 2003, 1),
                t('x', undefined, 5),
                t('d', 1950, 0.01),
            ],
            'v1',
        );
        expect(d?.shares).toEqual([
            { decade: 1950, percentage: 1 },
            { decade: 1990, percentage: 20 },
            { decade: 2000, percentage: 30 },
        ]);
    });

    it('needs three titles with a release year', () => {
        expect(buildDecades([t('a', 1994, 6), t('b', undefined, 2), t('c', 2001, 1)], 'v1')).toBe(
            undefined,
        );
    });
});

describe('buildYearInReview', () => {
    const show = (id: string, hours: number, year?: number): YearHighlightTitle => ({
        internalId: id,
        title: id,
        mediaType: 'series',
        year,
        seconds: hours * H,
    });
    const access = {} as MediaAccessBoundary;
    const user = 'u1' as UserId;

    function highlights(over: Partial<YearHighlights> = {}): YearHighlights {
        const titles = [show('a', 10, 2008), show('b', 4, 1999), show('c', 2, 2015)];
        return {
            titles,
            totals: { seconds: 16 * H, movies: 0, episodes: 20 },
            rhythm: {
                peakWeekday: 5,
                peakHour: 21,
                window: { start: '19:00', end: '23:30' },
                longestStreakDays: 4,
                bingeDays: 2,
            },
            finished: titles
                .map((x, i) => ({ ...x, internalId: `f${i}` }))
                .concat([3, 4, 5, 6].map((i) => show(`f${i}`, 1))),
            abandoned: [1, 2, 3, 4].map((i) => ({
                show: show(`d${i}`, 5 - i),
                watched: i,
                total: 10,
            })),
            binge: { show: titles[0], episodes: 5, date: '2025-03-02' },
            actor: { name: 'Lead', titles: [...titles, show('e', 1), show('f', 1)] },
            ...over,
        };
    }

    function mockRest(): void {
        stats.getTopTitles.mockResolvedValue({ shows: [], movies: [] });
        stats.getGenreStats.mockResolvedValue({
            genres: [{ genreId: 99, genreName: 'Documentary', percentage: 40 }],
        });
        stats.getYearJourneyCandidates.mockResolvedValue([]);
    }

    it('maps the cards and their caps from the highlights', async () => {
        stats.getYearHighlights.mockResolvedValue(highlights());
        mockRest();
        const r = await buildYearInReview(user, 2025, access, 'v1');
        expect(r).not.toBeNull();
        expect(r?.watchTimeMs).toBe(16 * H * 1000);
        expect(r?.titlesWatched).toBe(20);
        expect(r?.episodesWatched).toBe(20);
        expect(r?.moviesWatched).toBe(0);
        expect(r?.peakWeekday).toBe(5);
        expect(r?.peakHour).toBe(21);
        expect(r?.typicalWindow).toEqual({ start: '19:00', end: '23:30' });
        expect(r?.longestStreakDays).toBe(4);
        expect(r?.bingeDays).toBe(2);
        expect(r?.bingeRecord).toMatchObject({
            episodes: 5,
            date: '2025-03-02',
            title: { id: 'a' },
        });
        expect(r?.finishedShows?.count).toBe(7);
        expect(r?.finishedShows?.titles).toHaveLength(6);
        expect(
            r?.abandonedShows.map((x) => [x.title.id, x.episodesWatched, x.episodesTotal]),
        ).toEqual([
            ['d1', 1, 10],
            ['d2', 2, 10],
            ['d3', 3, 10],
        ]);
        expect(r?.favoriteActor).toMatchObject({ name: 'Lead', titleCount: 5 });
        expect(r?.favoriteActor?.titles).toHaveLength(4);
        expect(r?.favoriteDirector).toBeUndefined();
        expect(r?.decades?.topDecade).toBe(2000);
        expect(r?.topGenres).toEqual([{ name: 'Documentary', genreId: 99, percentage: 40 }]);
    });

    it('is null below the visible minimum, without asking for anything else', async () => {
        stats.getTopTitles.mockClear();
        stats.getYearHighlights.mockResolvedValue(
            highlights({ totals: { seconds: 20 * H, movies: 1, episodes: 1 } }),
        );
        expect(await buildYearInReview(user, 2025, access, 'v1')).toBeNull();
        stats.getYearHighlights.mockResolvedValue(
            highlights({ totals: { seconds: 60, movies: 3, episodes: 9 } }),
        );
        expect(await buildYearInReview(user, 2025, access, 'v1')).toBeNull();
        expect(stats.getTopTitles).not.toHaveBeenCalled();
    });
});

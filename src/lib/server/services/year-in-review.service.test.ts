// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi } from 'vitest';

vi.mock('./personal-stats.service.js', () => ({ personalStatsService: {} }));

import { buildDecades, buildJourney } from './year-in-review.service.js';
import type { YearHighlightTitle, YearJourneyCandidate } from './personal-stats.service.js';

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

    it('needs three titles with a release year', () => {
        expect(buildDecades([t('a', 1994, 6), t('b', undefined, 2), t('c', 2001, 1)], 'v1')).toBe(
            undefined,
        );
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi } from 'vitest';

vi.mock('../database/connection.js', () => ({ getDb: vi.fn() }));

import { topPerson, yearRhythm } from './personal-stats.service.js';
import type { YearHighlightTitle } from './personal-stats.service.js';

const H = 3600;

function title(
    id: string,
    hours: number,
    mediaType: 'movie' | 'series' = 'movie',
): YearHighlightTitle {
    return { internalId: id, title: id, mediaType, seconds: hours * H };
}

describe('topPerson', () => {
    const byId = new Map(
        [
            title('m1', 3),
            title('m2', 2),
            title('m3', 1),
            title('s1', 9, 'series'),
            title('s2', 8, 'series'),
        ].map((t) => [t.internalId, t]),
    );
    const actor = (media_id: string, name: string) => ({ media_id, name, role: 'actor' as const });
    const director = (media_id: string, name: string) => ({
        media_id,
        name,
        role: 'director' as const,
    });

    it('counts one person across spelling of case and spaces', () => {
        const p = topPerson(
            [actor('m1', 'Jane Doe'), actor('m2', 'jane  doe '), actor('m3', 'JANE DOE')],
            byId,
            'actor',
            3,
        );
        expect(p?.titles.map((t) => t.internalId)).toEqual(['m1', 'm2', 'm3']);
    });

    it('breaks a tie on titles by watch time, then by name', () => {
        const byTime = topPerson(
            [actor('m3', 'A'), actor('m2', 'A'), actor('m1', 'B'), actor('m2', 'B')],
            byId,
            'actor',
            2,
        );
        expect(byTime?.name).toBe('B');
        const byName = topPerson(
            [actor('m1', 'Zed'), actor('m2', 'Zed'), actor('m1', 'Amy'), actor('m2', 'Amy')],
            byId,
            'actor',
            2,
        );
        expect(byName?.name).toBe('Amy');
    });

    it('needs the minimum number of titles', () => {
        expect(topPerson([actor('m1', 'A'), actor('m2', 'A')], byId, 'actor', 3)).toBeUndefined();
    });

    it('counts directors on movies only', () => {
        expect(
            topPerson(
                [director('s1', 'Show Creator'), director('s2', 'Show Creator')],
                byId,
                'director',
                2,
            ),
        ).toBeUndefined();
    });
});

describe('yearRhythm', () => {
    const s = (
        day: string,
        dow: number,
        hour: number,
        hours = 1,
        root = 'x',
        type: 'movie' | 'series' = 'series',
    ) => ({
        root_id: root,
        media_type: type,
        seconds: hours * H,
        day,
        dow,
        hour,
        hod: (hour + 18) % 24,
    });

    it('is empty without sessions', () => {
        expect(yearRhythm([])).toEqual({ longestStreakDays: 0, bingeDays: 0 });
    });

    it('takes the busiest weekday-hour cell, ties to the earlier one', () => {
        const r = yearRhythm([
            s('2025-01-03', 5, 21),
            s('2025-01-10', 5, 21),
            s('2025-01-06', 1, 20),
            s('2025-01-13', 1, 20),
        ]);
        expect([r.peakWeekday, r.peakHour]).toEqual([1, 20]);
    });

    it('counts the longest run of days, across a month end', () => {
        const r = yearRhythm(
            ['2025-01-30', '2025-01-31', '2025-02-01', '2025-02-03', '2025-02-04'].map((d) =>
                s(d, 0, 20),
            ),
        );
        expect(r.longestStreakDays).toBe(3);
    });

    it('counts a day with 3 h of one series once, and not 3 h split over shows or movies', () => {
        const r = yearRhythm([
            s('2025-03-01', 6, 14, 2, 'a'),
            s('2025-03-01', 6, 17, 1.5, 'a'),
            s('2025-03-01', 6, 20, 3, 'b'),
            s('2025-03-02', 0, 14, 2, 'a'),
            s('2025-03-02', 0, 17, 2, 'b'),
            s('2025-03-03', 1, 20, 4, 'm', 'movie'),
        ]);
        expect(r.bingeDays).toBe(1);
    });

    it('puts the window between the 10th and 90th percentile of start times', () => {
        const r = yearRhythm(
            [18, 19, 20, 21, 22, 23, 0, 1, 20, 21].map((h, i) => s(`2025-04-${10 + i}`, 0, h)),
        );
        expect(r.window?.start).toMatch(/^(18|19):\d\d$/);
        expect(r.window?.end).toMatch(/^(23|00):\d\d$/);
    });
});

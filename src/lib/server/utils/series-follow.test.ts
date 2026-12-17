// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Example data is invented. */
import { describe, it, expect } from 'vitest';
import { classifySeriesFollow, followRank, type SeriesFollowStats } from './series-follow.js';

const NOW = new Date('2026-12-17T10:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const stats = (over: Partial<SeriesFollowStats> = {}): SeriesFollowStats => ({
    recentAired: 8,
    recentWatched: 8,
    medianLagDays: 0,
    lastWatchedAt: daysAgo(5),
    ...over,
});

describe('classifySeriesFollow', () => {
    it('is regular: fresh, caught up, quick, with enough watched', () => {
        expect(classifySeriesFollow(stats(), NOW)).toBe('regular');
    });
    it('allows one unwatched recent episode, not two', () => {
        expect(classifySeriesFollow(stats({ recentWatched: 7 }), NOW)).toBe('regular');
        expect(classifySeriesFollow(stats({ recentWatched: 6 }), NOW)).toBe('casual');
    });
    it('needs a median lag of 7 days or less', () => {
        expect(classifySeriesFollow(stats({ medianLagDays: 7 }), NOW)).toBe('regular');
        expect(classifySeriesFollow(stats({ medianLagDays: 7.5 }), NOW)).toBe('casual');
        expect(classifySeriesFollow(stats({ medianLagDays: null }), NOW)).toBe('casual');
    });
    it('needs at least two recent episodes watched', () => {
        expect(classifySeriesFollow(stats({ recentAired: 1, recentWatched: 1 }), NOW)).toBe(
            'casual',
        );
        expect(classifySeriesFollow(stats({ recentAired: 2, recentWatched: 2 }), NOW)).toBe(
            'regular',
        );
    });
    it('needs a watch within 30 days', () => {
        expect(classifySeriesFollow(stats({ lastWatchedAt: daysAgo(30) }), NOW)).toBe('regular');
        expect(classifySeriesFollow(stats({ lastWatchedAt: daysAgo(31) }), NOW)).toBe('casual');
    });
    it('is lapsed after 90 days without a watch, and when never watched', () => {
        expect(classifySeriesFollow(stats({ lastWatchedAt: daysAgo(90) }), NOW)).toBe('casual');
        expect(classifySeriesFollow(stats({ lastWatchedAt: daysAgo(91) }), NOW)).toBe('lapsed');
        expect(classifySeriesFollow(stats({ lastWatchedAt: null }), NOW)).toBe('lapsed');
        expect(classifySeriesFollow(undefined, NOW)).toBe('lapsed');
    });
    it("tells a follower on air day from one who is catching up (Leon's cases)", () => {
        expect(
            classifySeriesFollow(
                stats({ recentAired: 8, recentWatched: 8, medianLagDays: 0 }),
                NOW,
            ),
        ).toBe('regular');
        expect(
            classifySeriesFollow(
                stats({ recentAired: 10, recentWatched: 8, medianLagDays: 4 }),
                NOW,
            ),
        ).toBe('casual');
        expect(classifySeriesFollow(stats({ lastWatchedAt: daysAgo(390) }), NOW)).toBe('lapsed');
    });
});

describe('followRank', () => {
    it('sorts regular before casual before lapsed', () => {
        const order = ['lapsed', 'casual', 'regular'] as const;
        expect([...order].sort((a, b) => followRank(a) - followRank(b))).toEqual([
            'regular',
            'casual',
            'lapsed',
        ]);
        expect(followRank(undefined)).toBe(followRank('casual'));
    });
});

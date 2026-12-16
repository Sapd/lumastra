// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** The day in words and the list block of "what's out this week". Example titles are invented. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WatchedSeriesRelease } from '$lib/server/database/queries/series-progress.queries.js';
import { AssistantUiBlockSchema } from '$lib/schemas/assistant-ui.js';

vi.mock('$lib/server/database/queries/series-progress.queries.js', () => ({
    listWatchedSeriesReleases: vi.fn(),
}));
vi.mock('./assistant-tools/series-progress.tool.js', () => ({
    calendarIncludesMonitored: () => false,
}));
vi.mock('$lib/server/utils/excluded-series.js', () => ({
    getExcludedSeriesKeys: vi.fn(),
}));

import { buildReleasesBlock, dayOffset, relativeDayText, releaseName } from './release-week.js';

const savedTz = process.env.TZ;
afterEach(() => {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
});

function release(overrides: Partial<WatchedSeriesRelease> = {}): WatchedSeriesRelease {
    return {
        seriesId: 's1',
        seriesTitle: 'Georgie & Mandy',
        episodeId: 'e1',
        seasonNumber: 2,
        episodeNumber: 9,
        title: null,
        date: '2026-12-18',
        released: false,
        available: false,
        ...overrides,
    };
}

describe('relativeDayText', () => {
    // 2026-12-16 is a Wednesday.
    const noon = new Date('2026-12-16T12:00:00Z');

    it('says yesterday, today, tomorrow, a weekday, then a date', () => {
        process.env.TZ = 'Europe/Berlin';
        const day = (d: string, locale: 'en' | 'de' = 'en') => relativeDayText(d, noon, locale);
        expect(day('2026-12-15')).toBe('yesterday');
        expect(day('2026-12-16')).toBe('today');
        expect(day('2026-12-17')).toBe('tomorrow');
        expect(day('2026-12-18')).toBe('Friday');
        expect(day('2026-12-18', 'de')).toBe('Freitag');
        expect(day('2026-12-16', 'de')).toBe('heute');
        expect(day('2026-12-17', 'de')).toBe('morgen');
        expect(day('2026-12-15', 'de')).toBe('gestern');
        expect(day('2026-12-14')).toBe('Monday');
        expect(day('2026-12-23')).toBe('12/23');
    });

    it('follows the server local day around midnight', () => {
        process.env.TZ = 'Europe/Berlin';
        // 22:30 UTC on the 16th is 23:30 in Berlin: still the 16th.
        const before = new Date('2026-12-16T22:30:00Z');
        expect(relativeDayText('2026-12-16', before, 'en')).toBe('today');
        expect(relativeDayText('2026-12-17', before, 'en')).toBe('tomorrow');
        // One hour later it is 00:30 on the 17th.
        const after = new Date('2026-12-16T23:30:00Z');
        expect(relativeDayText('2026-12-16', after, 'en')).toBe('yesterday');
        expect(relativeDayText('2026-12-17', after, 'en')).toBe('today');
        expect(relativeDayText('2026-12-18', after, 'de')).toBe('morgen');
        expect(dayOffset('2026-12-17', after)).toBe(0);
    });
});

describe('buildReleasesBlock', () => {
    const now = new Date('2026-12-16T12:00:00Z');

    it('lists the episodes in the given order, with Play only for one in the library', () => {
        process.env.TZ = 'Europe/Berlin';
        const block = buildReleasesBlock(
            [
                release({ date: '2026-12-16', available: true, released: true }),
                release({ seriesTitle: 'Ghosts', seasonNumber: 5, episodeNumber: 7 }),
            ],
            now,
            'de',
        );
        expect(() => AssistantUiBlockSchema.parse(block)).not.toThrow();
        expect(block).toEqual({
            type: 'releases',
            items: [
                {
                    series: 'Georgie & Mandy',
                    episode: 'S2E9',
                    day: 'heute',
                    date: '2026-12-16',
                    href: '/watch/e1',
                },
                { series: 'Ghosts', episode: 'S5E7', day: 'Freitag', date: '2026-12-18' },
            ],
        });
    });

    it('shows a real episode title and no placeholder', () => {
        const block = buildReleasesBlock(
            [release({ title: 'The Last Pear' }), release({ title: null, episodeNumber: 10 })],
            now,
            'en',
        );
        const items = (block as { items: { title?: string }[] }).items;
        expect(items[0].title).toBe('The Last Pear');
        expect(items[1]).not.toHaveProperty('title');
    });

    it('flattens a multi-line title to one line', () => {
        const block = buildReleasesBlock(
            [release({ title: 'One\n\nTwo', seriesTitle: 'Sea\nHarbour' })],
            now,
            'en',
        );
        expect(block).toMatchObject({ items: [{ series: 'Sea Harbour', title: 'One Two' }] });
    });

    it('is null when no episode has a series title and number', () => {
        expect(
            buildReleasesBlock(
                [release({ seasonNumber: null }), release({ seriesTitle: '' })],
                now,
                'en',
            ),
        ).toBeNull();
        expect(buildReleasesBlock([], now, 'en')).toBeNull();
    });
});

describe('releaseName', () => {
    it('is the series and the short episode code', () => {
        expect(releaseName(release())).toBe('Georgie & Mandy S2E9');
        expect(releaseName(release({ seriesTitle: ' ' }))).toBeNull();
    });
});

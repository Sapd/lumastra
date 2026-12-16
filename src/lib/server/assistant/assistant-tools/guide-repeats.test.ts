// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Repeat detection for TV guide rows. Invented titles. */
import { describe, expect, it } from 'vitest';
import {
    detectRepeats,
    hasRepeatMarker,
    isMatchShapedTitle,
    isOddHourSlot,
    normalizeGuideTitle,
    titlesToLookUp,
    type GuideRepeatRow,
} from './guide-repeats.js';

const TZ = 'Europe/Berlin';
/** 2026-12-18 at the given Berlin hour (winter: UTC+1). */
const at = (hour: number, day = 18): Date => new Date(Date.UTC(2026, 11, day, hour - 1, 0));
const row = (title: string, start: Date, description: string | null = null): GuideRepeatRow => ({
    title,
    description,
    start_time: start,
});

describe('hasRepeatMarker', () => {
    it.each([
        ['Topliga Wiederholung', null],
        ['Topliga', 'Wdh. vom Vortag'],
        ['Topliga', 'Re-Live: das Spiel'],
        ['Topliga', 'Aufzeichnung vom Samstag'],
        ['Topliga Highlights', null],
        ['Topliga', 'Záznam zápasu'],
        ['Topliga', 'Replica del match'],
        ['Topliga (R)', null],
    ])('finds the marker in %s / %s', (title, description) => {
        expect(hasRepeatMarker(title, description)).toBe(true);
    });

    it('does not fire on look-alike words', () => {
        expect(hasRepeatMarker('Wdhxyz Show', 'A repeating pattern')).toBe(false);
        expect(hasRepeatMarker('Topliga live', null)).toBe(false);
    });
});

describe('isMatchShapedTitle', () => {
    it.each(['Alpha FC - Beta SC', 'Alpha vs Beta', 'Liga: Alpha – Beta'])(
        '%s is a fixture',
        (t) => {
            expect(isMatchShapedTitle(t)).toBe(true);
        },
    );
    it.each(['Tagesschau', 'Spider-Man', 'Topliga live'])('%s is not', (t) => {
        expect(isMatchShapedTitle(t)).toBe(false);
    });
});

describe('isOddHourSlot', () => {
    it('is true from 02:00 to 11:59 local time only', () => {
        expect(isOddHourSlot(at(1), TZ)).toBe(false);
        expect(isOddHourSlot(at(2), TZ)).toBe(true);
        expect(isOddHourSlot(at(11), TZ)).toBe(true);
        expect(isOddHourSlot(at(12), TZ)).toBe(false);
        expect(isOddHourSlot(at(20), TZ)).toBe(false);
    });
});

describe('normalizeGuideTitle', () => {
    it('ignores case, accents and punctuation', () => {
        expect(normalizeGuideTitle('Café  Röstung: Spaß!')).toBe('cafe rostung spass');
    });
});

describe('detectRepeats', () => {
    it('marks a match-shaped title in the morning and keeps the evening one', () => {
        const flags = detectRepeats([row('Alpha - Beta', at(8)), row('Alpha - Beta', at(20, 19))], {
            timeZone: TZ,
        });
        expect(flags).toEqual([true, true]);
        // The evening game alone is the first airing.
        expect(detectRepeats([row('Alpha - Beta', at(20))], { timeZone: TZ })).toEqual([false]);
    });

    it('marks the later of two airings of the same match, not the first', () => {
        const flags = detectRepeats(
            [row('Alpha - Beta', at(20, 19)), row('Alpha - Beta', at(20, 18))],
            { timeZone: TZ },
        );
        expect(flags).toEqual([true, false]);
    });

    it('does not call a daily show a repeat just because the title recurs', () => {
        const flags = detectRepeats(
            [
                row('Abendnachrichten', at(20, 18), 'Meldungen vom Freitag'),
                row('Abendnachrichten', at(20, 19), 'Meldungen vom Samstag'),
            ],
            { timeZone: TZ },
        );
        expect(flags).toEqual([false, false]);
    });

    it('calls a recurring title a repeat when the description is identical', () => {
        const flags = detectRepeats(
            [
                row('Abendnachrichten', at(20, 18), 'Dieselbe Folge'),
                row('Abendnachrichten', at(20, 19), 'Dieselbe Folge'),
            ],
            { timeZone: TZ },
        );
        expect(flags).toEqual([false, true]);
    });

    it('uses the lookup for a first airing outside the rows', () => {
        const rows = [row('Alpha - Beta', at(20, 19))];
        const earliest = new Map([[normalizeGuideTitle('Alpha - Beta'), at(20, 18)]]);
        expect(detectRepeats(rows, { timeZone: TZ, earliestByTitle: earliest })).toEqual([true]);
        const later = new Map([[normalizeGuideTitle('Alpha - Beta'), at(20, 25)]]);
        expect(detectRepeats(rows, { timeZone: TZ, earliestByTitle: later })).toEqual([false]);
    });

    it('marks a text marker whatever the time', () => {
        expect(detectRepeats([row('Topliga', at(20), 'Wiederholung')], { timeZone: TZ })).toEqual([
            true,
        ]);
    });
});

describe('titlesToLookUp', () => {
    it('returns the distinct match-shaped titles only', () => {
        const rows = [
            row('Alpha - Beta', at(20)),
            row('Alpha - Beta', at(21)),
            row('Quiz', at(20)),
        ];
        expect(titlesToLookUp(rows)).toEqual(['Alpha - Beta']);
    });
});

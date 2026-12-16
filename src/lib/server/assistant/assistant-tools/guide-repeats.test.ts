// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Repeat detection for TV guide rows. Invented titles. */
import { describe, expect, it } from 'vitest';
import {
    detectRepeats,
    hasRepeatMarker,
    isMatchShapedTitle,
    isOddHourSlot,
    localHourOf,
    normalizeGuideTitle,
    titlesToLookUp,
    type GuideRepeatRow,
} from './guide-repeats.js';

const TZ = 'Europe/Berlin';
/** 2026-12-18 at the given Berlin hour (winter: UTC+1). */
const at = (hour: number, day = 18): Date => new Date(Date.UTC(2026, 11, day, hour - 1, 0));
const row = (
    title: string,
    start: Date,
    description: string | null = null,
    extra: Partial<GuideRepeatRow> = {},
): GuideRepeatRow => ({
    title,
    description,
    start_time: start,
    ...extra,
});
const SPORT = { genres: 'Sport Fußball' };

describe('hasRepeatMarker', () => {
    it.each([
        ['Topliga Wiederholung', null],
        ['Topliga', 'Wdh. vom Vortag'],
        ['Topliga', 'Re-Live: das Spiel'],
        ['Topliga', 'Aufzeichnung vom Samstag'],
        ['Topliga Highlights', null],
        ['Topliga', 'Wiederholung des Spiels'],
        ['Topliga', 'Záznam zápasu'],
        ['Topliga', 'Replica del match'],
        ['Topliga (R)', null],
    ])('finds the marker in %s / %s', (title, description) => {
        expect(hasRepeatMarker(title, description)).toBe(true);
    });

    it('counts "Highlights" in the title only, not in a description', () => {
        expect(hasRepeatMarker('Topliga', 'Highlights gibt es danach')).toBe(false);
        expect(hasRepeatMarker('Topliga', 'Das Spiel live, Highlights danach')).toBe(false);
    });

    it('does not fire on look-alike words', () => {
        expect(hasRepeatMarker('Wdhxyz Show', 'A repeating pattern')).toBe(false);
        expect(hasRepeatMarker('Topliga live', null)).toBe(false);
    });
});

describe('isMatchShapedTitle', () => {
    it.each([
        ['Bundesliga: Alpha FC - Beta SC', null],
        ['Alpha vs Beta', 'Fußball'],
        ['Alpha gegen Beta', 'Sport'],
        ['Liga: Alpha – Beta', null],
        ['Hamburger SV - Schalke 04', 'Sport'],
        ['Canelo - Crawford', 'Sport'],
    ])('%s is a fixture', (t, genres) => {
        expect(isMatchShapedTitle(t, genres)).toBe(true);
    });
    it.each([
        ['Tagesschau', null],
        ['Spider-Man', null],
        ['Topliga live', null],
        ['Navy CIS - Folge 5', null],
        ['Navy CIS - Folge 5', 'Krimi'],
        ['Volle Kanne - Service täglich', null],
        ['Bundesliga - Teil 2', 'Sport'],
        ['Alpha - Beta', null],
        ['Alpha - Beta', 'Magazin'],
        ['Die lange Nacht der großen Fußballmomente - Rückblick auf ein Jahr', 'Sport'],
    ])('%s (%s) is not', (t, genres) => {
        expect(isMatchShapedTitle(t, genres)).toBe(false);
    });
});

describe('localHourOf', () => {
    it('uses an explicit zone: TZ, else Europe/Berlin', () => {
        const instant = new Date(Date.UTC(2026, 11, 18, 3, 0));
        const saved = process.env.TZ;
        try {
            delete process.env.TZ;
            expect(localHourOf(instant)).toBe(4);
            process.env.TZ = 'America/New_York';
            expect(localHourOf(instant)).toBe(22);
            process.env.TZ = 'Not/AZone';
            expect(localHourOf(instant)).toBe(4);
        } finally {
            if (saved === undefined) delete process.env.TZ;
            else process.env.TZ = saved;
        }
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
    const opts = { timeZone: TZ, now: at(12, 10).getTime() };

    it('marks a later airing of a match whose earlier airing exists', () => {
        const flags = detectRepeats(
            [
                row('Bundesliga: Alpha - Beta', at(8, 19), null, SPORT),
                row('Bundesliga: Alpha - Beta', at(20, 18), null, SPORT),
            ],
            opts,
        );
        expect(flags).toEqual([true, false]);
    });

    it('keeps a single evening match as a first airing', () => {
        expect(detectRepeats([row('Bundesliga: Alpha - Beta', at(20), null, SPORT)], opts)).toEqual(
            [false],
        );
    });

    it('does not call a match listed once at 04:00 a repeat (boxing is live at night)', () => {
        const start = at(4, 18);
        const end = new Date(start.getTime() + 3 * 3600_000);
        const live = { timeZone: TZ, now: start.getTime() + 3600_000 };
        const boxing = row('Canelo - Crawford', start, null, { ...SPORT, end_time: end });
        expect(detectRepeats([boxing], live)).toEqual([false]);
        // Not live yet and still listed once: the same, there is nothing it repeats.
        expect(detectRepeats([boxing], opts)).toEqual([false]);
    });

    it('marks a 10:00 match with an earlier airing as a repeat', () => {
        const flags = detectRepeats(
            [
                row('Hamburger SV - Schalke 04', at(10, 19), null, SPORT),
                row('Hamburger SV - Schalke 04', at(20, 18), null, SPORT),
            ],
            opts,
        );
        expect(flags).toEqual([true, false]);
    });

    it('marks a morning match that has a later airing in the rows, unless it is live now', () => {
        const rows = [
            row('Hamburger SV - Schalke 04', at(10, 18), null, {
                ...SPORT,
                end_time: at(12, 18),
            }),
            row('Hamburger SV - Schalke 04', at(20, 18), null, SPORT),
        ];
        expect(detectRepeats(rows, { timeZone: TZ, now: at(15, 17).getTime() })[0]).toBe(true);
        expect(detectRepeats(rows, { timeZone: TZ, now: at(11, 18).getTime() })[0]).toBe(false);
    });

    it('does not mark "Navy CIS - Folge 5" at 06:00', () => {
        expect(
            detectRepeats(
                [
                    row('Navy CIS - Folge 5', at(6, 19), null, { genres: 'Krimi' }),
                    row('Navy CIS - Folge 5', at(6, 18), null, { genres: 'Krimi' }),
                ],
                opts,
            ),
        ).toEqual([false, false]);
    });

    it('does not call a daily show a repeat over three days, whatever the description', () => {
        const flags = detectRepeats(
            [17, 18, 19].map((d) => row('Tagesschau', at(17, d), 'Nachrichten des Tages')),
            opts,
        );
        expect(flags).toEqual([false, false, false]);
    });

    it('uses the lookup for a first airing outside the rows', () => {
        const rows = [row('Bundesliga: Alpha - Beta', at(20, 19), null, SPORT)];
        const key = normalizeGuideTitle('Bundesliga: Alpha - Beta');
        expect(
            detectRepeats(rows, { ...opts, earliestByTitle: new Map([[key, at(20, 18)]]) }),
        ).toEqual([true]);
        expect(
            detectRepeats(rows, { ...opts, earliestByTitle: new Map([[key, at(20, 25)]]) }),
        ).toEqual([false]);
    });

    it('marks a strong text marker whatever the time, a description "Highlights" never', () => {
        expect(detectRepeats([row('Topliga', at(20), 'Wiederholung')], opts)).toEqual([true]);
        expect(detectRepeats([row('Topliga', at(20), 'Highlights gibt es danach')], opts)).toEqual([
            false,
        ]);
    });
});

describe('titlesToLookUp', () => {
    it('returns the distinct match-shaped titles only', () => {
        const rows = [
            row('Bundesliga: Alpha - Beta', at(20)),
            row('Bundesliga: Alpha - Beta', at(21)),
            row('Quiz - Show', at(20)),
        ];
        expect(titlesToLookUp(rows)).toEqual(['Bundesliga: Alpha - Beta']);
    });
});

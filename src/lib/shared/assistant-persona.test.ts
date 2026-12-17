// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { hashSeed, personaMoment, pickIndex } from './assistant-persona.js';

/** A local date: month is 1-based. */
const at = (y: number, mo: number, d: number, h = 12, min = 0) => new Date(y, mo - 1, d, h, min);

describe('personaMoment', () => {
    it.each([
        [0, 'late'],
        [4, 'late'],
        [5, 'morning'],
        [10, 'morning'],
        [11, 'lunch'],
        [13, 'lunch'],
        [14, 'afternoon'],
        [17, 'afternoon'],
        [18, 'evening'],
        [22, 'evening'],
        [23, 'late'],
    ])('hour %i is %s', (hour, slot) => {
        // 2026-03-04 is a Wednesday: no special day.
        expect(personaMoment(at(2026, 3, 4, hour)).slot).toBe(slot);
        expect(personaMoment(at(2026, 3, 4, hour)).specials).toEqual([]);
    });

    it('knows Friday evening and Sunday afternoon, not Friday morning or Saturday', () => {
        expect(personaMoment(at(2026, 3, 6, 20)).specials).toEqual(['friday']);
        expect(personaMoment(at(2026, 3, 6, 9)).specials).toEqual([]);
        expect(personaMoment(at(2026, 3, 8, 15)).specials).toEqual(['sunday']);
        expect(personaMoment(at(2026, 3, 8, 10)).specials).toEqual([]);
        expect(personaMoment(at(2026, 3, 7, 20)).specials).toEqual([]);
    });

    it('knows the festive season and the turn of the year', () => {
        // Mid-December: the season, time of day still counts.
        const dec = personaMoment(at(2026, 12, 18, 21));
        expect(dec).toMatchObject({
            slot: 'evening',
            specials: ['friday', 'christmas'],
            strong: false,
        });
        expect(personaMoment(at(2026, 12, 1, 15)).specials).toEqual(['christmas']);
        // Christmas days: only the festive texts.
        expect(personaMoment(at(2026, 12, 24, 20))).toMatchObject({
            specials: ['christmas'],
            strong: true,
        });
        expect(personaMoment(at(2026, 12, 26, 9)).strong).toBe(true);
        expect(personaMoment(at(2026, 12, 28, 15))).toMatchObject({
            specials: ['newyear'],
            strong: false,
        });
        expect(personaMoment(at(2026, 12, 31, 22))).toMatchObject({
            specials: ['newyear'],
            strong: true,
        });
        expect(personaMoment(at(2027, 1, 1, 12))).toMatchObject({
            specials: ['newyear'],
            strong: true,
        });
        expect(personaMoment(at(2027, 1, 2, 16))).toMatchObject({
            specials: ['newyear'],
            strong: false,
        });
        expect(personaMoment(at(2027, 1, 3, 12)).specials).toEqual([]);
        expect(personaMoment(at(2026, 11, 30, 12)).specials).toEqual([]);
        // Not in the morning of an ordinary December day.
        expect(personaMoment(at(2026, 12, 18, 8)).specials).toEqual([]);
        expect(personaMoment(at(2026, 12, 27, 9)).specials).toEqual([]);
    });

    it("names the day in the clock's own zone", () => {
        expect(personaMoment(at(2026, 12, 18, 23, 59)).day).toBe('2026-12-18');
        expect(personaMoment(at(2026, 1, 5, 0, 1)).day).toBe('2026-01-05');
    });
});

describe('pickIndex', () => {
    it('is stable for a user, day and kind, and in range', () => {
        const seed = hashSeed('user-1');
        const a = pickIndex(seed, '2026-12-18', 'line', 7);
        expect(pickIndex(seed, '2026-12-18', 'line', 7)).toBe(a);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThan(7);
        expect(pickIndex(seed, '2026-12-18', 'line', 0)).toBe(0);
    });

    it('moves from day to day and differs between users', () => {
        const days = Array.from(
            { length: 14 },
            (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`,
        );
        const seed = hashSeed('user-1');
        const picks = new Set(days.map((d) => pickIndex(seed, d, 'line', 12)));
        expect(picks.size).toBeGreaterThan(5);
        const other = days.map((d) => pickIndex(hashSeed('user-2'), d, 'line', 12));
        expect(other).not.toEqual(days.map((d) => pickIndex(seed, d, 'line', 12)));
    });
});

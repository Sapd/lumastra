// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { localDayKey, reviewYearFor } from './year-in-review';

describe('reviewYearFor', () => {
    it('offers the ending year in December', () => {
        expect(reviewYearFor(new Date(2026, 11, 1))).toBe(2026);
        expect(reviewYearFor(new Date(2026, 11, 31, 23, 59))).toBe(2026);
    });

    it('still offers the finished year in January', () => {
        expect(reviewYearFor(new Date(2027, 0, 1))).toBe(2026);
        expect(reviewYearFor(new Date(2027, 0, 31))).toBe(2026);
    });

    it('offers nothing in the rest of the year', () => {
        for (let month = 1; month <= 10; month++) {
            expect(reviewYearFor(new Date(2026, month, 15))).toBeNull();
        }
    });
});

describe('localDayKey', () => {
    it('is the local calendar day, zero-padded', () => {
        expect(localDayKey(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { localDay, localDayAsUtcMidnight } from './local-day.js';

describe('localDay', () => {
    // 23:30 UTC on the 16th is 00:30 on the 17th in Berlin (winter, UTC+1).
    const lateEvening = new Date('2026-12-16T23:30:00Z');

    it('is the local day, not the UTC day, just after local midnight', () => {
        expect(localDay(lateEvening, 'Europe/Berlin')).toBe('2026-12-17');
        expect(localDay(lateEvening, 'UTC')).toBe('2026-12-16');
        expect(localDay(new Date('2026-12-16T22:59:00Z'), 'Europe/Berlin')).toBe('2026-12-16');
    });

    it('reads TZ by default and survives an invalid zone', () => {
        const saved = process.env.TZ;
        try {
            process.env.TZ = 'Europe/Berlin';
            expect(localDay(lateEvening)).toBe('2026-12-17');
            expect(localDay(lateEvening, 'Not/AZone')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        } finally {
            if (saved === undefined) delete process.env.TZ;
            else process.env.TZ = saved;
        }
    });

    it('gives the calendar range start as midnight UTC of the local day', () => {
        expect(localDayAsUtcMidnight(lateEvening, 'Europe/Berlin').toISOString()).toBe(
            '2026-12-17T00:00:00.000Z',
        );
    });
});

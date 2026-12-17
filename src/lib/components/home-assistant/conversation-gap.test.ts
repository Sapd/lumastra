// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { FRESH_AFTER_MS, RESUMABLE_FOR_MS, gapDecision, lastMessageAt } from './conversation-gap';

const NOW = Date.parse('2026-12-17T20:00:00Z');
const HOUR = 60 * 60 * 1000;

describe('gapDecision', () => {
    it('continues a conversation that is still going', () => {
        expect(gapDecision(NOW - 5 * 60 * 1000, NOW)).toBe('continue');
        expect(gapDecision(NOW - FRESH_AFTER_MS + 1, NOW)).toBe('continue');
    });

    it('starts fresh after two quiet hours, with the earlier talk one click away for a day', () => {
        expect(gapDecision(NOW - FRESH_AFTER_MS, NOW)).toBe('fresh-resumable');
        expect(gapDecision(NOW - 5 * HOUR, NOW)).toBe('fresh-resumable');
        expect(gapDecision(NOW - RESUMABLE_FOR_MS + 1, NOW)).toBe('fresh-resumable');
    });

    it('starts fresh without an offer after a day', () => {
        expect(gapDecision(NOW - RESUMABLE_FOR_MS, NOW)).toBe('fresh');
        expect(gapDecision(NOW - 30 * 24 * HOUR, NOW)).toBe('fresh');
    });

    it('continues when there is nothing to go by', () => {
        expect(gapDecision(null, NOW)).toBe('continue');
    });
});

describe('lastMessageAt', () => {
    it('takes the newest valid date, whatever the order', () => {
        expect(
            lastMessageAt([
                { timestamp: new Date(NOW - 3 * HOUR) },
                { timestamp: new Date(NOW - HOUR) },
                { timestamp: new Date('not a date') },
                {},
                { timestamp: new Date(NOW - 2 * HOUR) },
            ]),
        ).toBe(NOW - HOUR);
    });

    it('is null for no messages or no dates', () => {
        expect(lastMessageAt([])).toBeNull();
        expect(lastMessageAt([{}, { timestamp: new Date('x') }])).toBeNull();
    });
});

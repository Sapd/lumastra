// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { PANEL_EASE, cubicBezier } from './box-motion';

describe('cubicBezier', () => {
    it('starts at 0, ends at 1 and never goes backwards', () => {
        expect(PANEL_EASE(0)).toBe(0);
        expect(PANEL_EASE(1)).toBe(1);
        let previous = 0;
        for (let t = 0.05; t <= 1; t += 0.05) {
            const value = PANEL_EASE(t);
            expect(value).toBeGreaterThanOrEqual(previous);
            previous = value;
        }
    });

    it('moves fast first for the (0.2, 0, 0, 1) curve', () => {
        expect(PANEL_EASE(0.25)).toBeGreaterThan(0.5);
    });

    it('is the identity for the linear control points', () => {
        const linear = cubicBezier(0, 0, 1, 1);
        expect(linear(0.3)).toBeCloseTo(0.3, 3);
    });
});

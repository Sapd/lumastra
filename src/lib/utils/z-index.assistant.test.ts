// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { Z } from './z-index';

describe('Z.ASSISTANT', () => {
    it('covers the page chrome, so nothing pokes through the full-screen modal on a phone', () => {
        expect(Z.ASSISTANT).toBeGreaterThan(Z.NAVBAR);
        expect(Z.ASSISTANT).toBeGreaterThan(Z.NAV_POPUP);
        expect(Z.ASSISTANT).toBeGreaterThan(Z.BOTTOM_NAV);
        expect(Z.ASSISTANT).toBeGreaterThan(Z.MUSIC_BAR);
    });

    it('stays below the modal tier, so a detail modal opened from a card stacks on top', () => {
        expect(Z.ASSISTANT).toBeLessThan(Z.MODAL);
        expect(Z.ASSISTANT).toBeLessThan(Z.MEDIA_HOVER_PREVIEW);
        expect(Z.ASSISTANT).toBeLessThan(Z.TOAST);
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { HomeChip } from '$lib/schemas/assistant-ui.js';
import { THREAD_CHIPS_MAX, threadChips } from './thread-chips';

const ai = (text: string): HomeChip => ({ kind: 'ai', text });
const label = (chip: HomeChip): string => (chip.kind === 'ai' ? chip.text : chip.kind);

describe('threadChips', () => {
    it('leaves out what was asked and what a follow-up already offers', () => {
        const chips = [
            ai("What's new this week?"),
            ai('More like Harbour Lights'),
            ai('Surprise me'),
        ];
        const shown = threadChips(
            chips,
            label,
            ['whats new this week'],
            ['More like Harbour Lights!'],
        );
        expect(shown.map((c) => c.label)).toEqual(['Surprise me']);
    });

    it('keeps the homepage order, drops repeats and stops at one short row', () => {
        const chips = Array.from({ length: 8 }, (_, i) => ai(`Idea ${i}`));
        chips.splice(1, 0, ai('idea 0'));
        const shown = threadChips(chips, label, [], []);
        expect(shown).toHaveLength(THREAD_CHIPS_MAX);
        expect(shown.map((c) => c.label)).toEqual([
            'Idea 0',
            'Idea 1',
            'Idea 2',
            'Idea 3',
            'Idea 4',
        ]);
    });

    it('carries the chip itself, so an answered chip still opens its answer', () => {
        const resolved: HomeChip = {
            kind: 'resolved',
            text: 'Continue Quillon',
            answer: 'S2 E3',
            ui: [],
        };
        expect(threadChips([resolved], () => 'Continue Quillon', [], [])[0].chip).toBe(resolved);
    });
});

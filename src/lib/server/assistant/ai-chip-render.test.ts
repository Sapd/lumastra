// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Example titles are invented. */
import { describe, it, expect } from 'vitest';
import { renderAiChip, renderAiChips } from './ai-chip-render.js';
import { AI_CHIP_MOODS, CHIP_MAX_CHARS, type AiChipItem } from './chip-validation.js';

describe('renderAiChip', () => {
    it('writes a title chip from a template in the locale, the title untouched', () => {
        const de = renderAiChip({ type: 'like', title: 'Quiet Silo' }, 'de');
        const en = renderAiChip({ type: 'like', title: 'Quiet Silo' }, 'en');
        expect(de).toContain('Quiet Silo');
        expect(en).toContain('Quiet Silo');
        expect(de).not.toEqual(en);
        // The broken free-text German the model used to write.
        expect(de).not.toMatch(/Ihrer|Liebling|Mediumsbibliothek/);
    });

    it('has a continue wording that names the title', () => {
        expect(renderAiChip({ type: 'continue', title: 'Dusk Atlas' }, 'de')).toMatch(/Dusk Atlas/);
        expect(renderAiChip({ type: 'continue', title: 'Dusk Atlas' }, 'en')).toMatch(/Dusk Atlas/);
    });

    it('renders every mood in both locales within the chip length', () => {
        for (const mood of AI_CHIP_MOODS) {
            for (const locale of ['en', 'de']) {
                const text = renderAiChip({ type: 'mood', mood }, locale);
                expect(text, `${mood} ${locale}`).toBeTruthy();
                expect(text!.length).toBeLessThanOrEqual(CHIP_MAX_CHARS);
                expect(text).not.toMatch(/^home_assistant|\{/);
            }
        }
    });

    it('writes German moods without English filler', () => {
        const all = AI_CHIP_MOODS.map((mood) => renderAiChip({ type: 'mood', mood }, 'de')).join(
            '|',
        );
        expect(all).not.toMatch(/\b(?:the|for|something|tonight)\b/i);
    });

    it('is stable for the same item and falls back to English for other locales', () => {
        const item: AiChipItem = { type: 'like', title: 'Quiet Silo' };
        expect(renderAiChip(item, 'de')).toBe(renderAiChip(item, 'de-DE'));
        expect(renderAiChip(item, 'fr')).toBe(renderAiChip(item, 'en'));
    });

    it('returns null when the text would be longer than a chip', () => {
        expect(renderAiChip({ type: 'like', title: 'x'.repeat(58) }, 'en')).toBeNull();
    });
});

describe('renderAiChips', () => {
    it('keeps order and drops repeats', () => {
        const out = renderAiChips(
            [
                { type: 'mood', mood: 'comedy' },
                { type: 'like', title: 'Quiet Silo' },
                { type: 'mood', mood: 'comedy' },
            ],
            'en',
        );
        expect(out).toHaveLength(2);
        expect(out[1]).toContain('Quiet Silo');
    });
});

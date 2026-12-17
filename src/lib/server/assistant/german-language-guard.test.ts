// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
    ANSWER_ENGLISH_EXTRAS,
    buildEnglishWordMatcher,
    CHIP_ENGLISH_WORDS,
    ENGLISH_FUNCTION_WORDS,
} from './german-language-guard.js';

describe('buildEnglishWordMatcher', () => {
    it('matches whole words only, over the union of the sets', () => {
        const re = buildEnglishWordMatcher([ENGLISH_FUNCTION_WORDS, ['matches?']], {
            boundary: 'letters-digits',
            ignoreCase: true,
        });
        expect(re.test('Das ist the Ende')).toBe(true);
        expect(re.test('Zwei Matches')).toBe(true);
        expect(re.test('Anderes Theater und Weiteres')).toBe(false);
    });

    it('is not global: repeated tests give the same answer', () => {
        const re = buildEnglishWordMatcher([['the']], { boundary: 'ascii', ignoreCase: false });
        expect([re.test('the'), re.test('the'), re.test('the')]).toEqual([true, true, true]);
    });

    it('respects case when asked to', () => {
        const re = buildEnglishWordMatcher([['the']], {
            boundary: 'letters-digits',
            ignoreCase: false,
        });
        expect(re.test('Wo war ich bei The Long Harbour')).toBe(false);
        expect(re.test('bei the Harbour')).toBe(true);
    });

    it('treats a hyphen as part of a word with the letters-hyphen boundary', () => {
        const re = buildEnglishWordMatcher([['the']], {
            boundary: 'letters-hyphen',
            ignoreCase: false,
        });
        expect(re.test('Mach-the-Beat')).toBe(false);
        expect(re.test('Mach the Beat')).toBe(true);
    });
});

describe('the shared sets', () => {
    it('keep the function words out of the per-use extras', () => {
        for (const word of ENGLISH_FUNCTION_WORDS) {
            expect(ANSWER_ENGLISH_EXTRAS).not.toContain(word);
            expect(CHIP_ENGLISH_WORDS).not.toContain(word);
        }
    });
});

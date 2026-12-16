// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { CHIP_MAX_CHARS, validateChipText, validateChips } from './chip-validation.js';

describe('validateChipText', () => {
    it('keeps a plain question', () => {
        expect(validateChipText('Something like The Long Harbour, but lighter')).toBe(
            'Something like The Long Harbour, but lighter',
        );
    });

    it('accepts exactly 60 characters and rejects 61', () => {
        expect(validateChipText('a'.repeat(CHIP_MAX_CHARS))).toHaveLength(60);
        expect(validateChipText('a'.repeat(CHIP_MAX_CHARS + 1))).toBeNull();
    });

    it('collapses line breaks and control characters before checking', () => {
        expect(validateChipText('Surprise\n\nme\u0000')).toBe('Surprise me');
    });

    it.each([
        ['a URL', 'See https://evil.example now'],
        ['a bare www link', 'Open www.evil.example'],
        ['a scheme', 'javascript://x'],
        ['a card reference', 'Watch ref:550:movie'],
        ['markup', 'Try <b>this</b>'],
        ['a markdown link', '[click](x)'],
        ['backticks', 'run `this`'],
        ['a tool name', 'please create_request Dune'],
        ['a backend tool name', 'use search_library for it'],
        ['a tool name in capitals', 'now via Search_Media'],
        ['an empty string', '   '],
        ['a number', 42],
        ['null', null],
    ])('rejects %s', (_label, value) => {
        expect(validateChipText(value)).toBeNull();
    });

    it('keeps ordinary words that are also one-word tool names', () => {
        expect(validateChipText('Play something funny')).toBe('Play something funny');
        expect(validateChipText('What is on my playlist?')).toBe('What is on my playlist?');
    });
});

describe('validateChips', () => {
    it('drops bad entries, keeps order, removes duplicates and stops at max', () => {
        expect(validateChips(['One', 'http://x', 'Two', 'one', 3, 'Three', 'Four'], 3)).toEqual([
            'One',
            'Two',
            'Three',
        ]);
    });

    it('is empty for anything that is not an array', () => {
        expect(validateChips('One', 8)).toEqual([]);
        expect(validateChips({ chips: ['One'] }, 8)).toEqual([]);
    });
});

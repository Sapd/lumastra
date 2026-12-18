// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import {
    CHIP_MAX_CHARS,
    sanitizeChipPart,
    validateChipText,
    validateChipItems,
    validateChips,
} from './chip-validation.js';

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

describe('content rules', () => {
    it.each([
        'What did critics say about Superman?',
        "What's Fargo's best episode?",
        'What are people saying about Jurassic World Rebirth?',
        'Was streamt gerade Neues?',
        'Welche Kritiken gibt es zu Dune?',
        'Was ist die beste Folge von Fargo?',
        'Zeig mir eine Fantasy-Serie in meiner Nähe',
        'Show me a fantasy series near me',
        'Any nearby cinema with sci-fi?',
        'Gibt es Krimis in der Nähe?',
    ])('drops the unanswerable chip %s', (chip) => {
        expect(validateChipText(chip)).toBeNull();
    });

    it.each([
        'Aehnliches wie The Menu',
        'Villae-Rollen von Anna Quill',
        'Etwas fuer einen Filmabend',
        'Gemuetlich zum Einkuscheln',
        'Was kann ich ueber Nacht sehen?',
    ])('drops the ae/oe/ue spelling %s in German', (chip) => {
        expect(validateChipText(chip, 'de')).toBeNull();
    });

    it('drops English words and mixed sentences in a German set', () => {
        expect(validateChipText('Zeig mir Something komplett Neues', 'de')).toBeNull();
        expect(validateChipText('Show me a good movie for tonight', 'de')).toBeNull();
    });

    it('keeps good German and English chips', () => {
        expect(validateChipText('Etwas wie The Menu, nur leichter', 'de')).not.toBeNull();
        expect(validateChipText('Gemütlich für den Sonntagabend', 'de')).not.toBeNull();
        expect(validateChipText('Wo war ich bei The Long Harbour?', 'de')).not.toBeNull();
        expect(validateChipText('Something like The Menu', 'en')).not.toBeNull();
        expect(validateChipText('Mad Max for tonight', 'en')).not.toBeNull();
    });

    it('drops a German chip in an English set', () => {
        expect(validateChipText('Etwas für den Abend, bitte', 'en')).toBeNull();
    });

    it('drops a German chip with a lower-case English word', () => {
        expect(validateChipText('Etwas like Spider-Man: Across the Spider-Verse', 'de')).toBeNull();
    });

    it('keeps English words that are part of a title in a German chip', () => {
        expect(validateChipText('Etwas wie The Lord of the Rings', 'de')).toBe(
            'Etwas wie The Lord of the Rings',
        );
        expect(validateChipText('Was ist neu in der Bibliothek?', 'de')).toBe(
            'Was ist neu in der Bibliothek?',
        );
        expect(validateChipText('Ähnlich wie "the long harbour"', 'de')).not.toBeNull();
    });
});

describe('sanitizeChipPart', () => {
    it('applies the structural checks but not the content filters', () => {
        expect(sanitizeChipPart('Netflix Reviews Fuer Trivia')).toBe('Netflix Reviews Fuer Trivia');
        expect(validateChipText('Netflix Reviews Fuer Trivia')).toBeNull();
        expect(sanitizeChipPart('see https://evil.example')).toBeNull();
        expect(sanitizeChipPart('<b>x</b>')).toBeNull();
        expect(sanitizeChipPart('a'.repeat(CHIP_MAX_CHARS + 1))).toBeNull();
        expect(sanitizeChipPart(5)).toBeNull();
    });
});

describe('validateChipItems', () => {
    const sources = {
        likeTitles: ['Quiet Silo', "Cooper's Camera", 'Haiyu!!', 'The Long Harbour'],
        continueTitles: ['Dusk Atlas'],
        liveTv: false,
    };

    it('keeps items that name a given title, ignoring case and punctuation, and uses the given spelling', () => {
        expect(
            validateChipItems(
                [
                    { type: 'like', title: 'quiet silo' },
                    { type: 'like', title: 'Haiyu' },
                    { type: 'continue', title: 'DUSK ATLAS' },
                ],
                8,
                sources,
            ),
        ).toEqual([
            { type: 'like', title: 'Quiet Silo' },
            { type: 'like', title: 'Haiyu!!' },
            { type: 'continue', title: 'Dusk Atlas' },
        ]);
    });

    it('drops a translated, shortened or invented title', () => {
        expect(
            validateChipItems(
                [
                    { type: 'like', title: 'Die Stille Silo' },
                    { type: 'like', title: 'Silo' },
                    { type: 'like', title: 'Pocket Comet' },
                ],
                8,
                sources,
            ),
        ).toEqual([]);
    });

    it('allows continue only for a series with episode progress', () => {
        expect(
            validateChipItems(
                [
                    { type: 'continue', title: 'The Long Harbour' },
                    { type: 'continue', title: 'Dusk Atlas' },
                ],
                8,
                sources,
            ),
        ).toEqual([{ type: 'continue', title: 'Dusk Atlas' }]);
        expect(
            validateChipItems([{ type: 'continue', title: 'Dusk Atlas' }], 8, {
                ...sources,
                continueTitles: [],
            }),
        ).toEqual([]);
    });

    it('accepts moods from the fixed set and tv_now only with Live TV', () => {
        const items = [
            { type: 'mood', mood: 'short_film' },
            { type: 'mood', mood: 'tv_now' },
            { type: 'mood', mood: 'horror_gore' },
            { type: 'mood' },
        ];
        expect(validateChipItems(items, 8, sources)).toEqual([
            { type: 'mood', mood: 'short_film' },
        ]);
        expect(validateChipItems(items, 8, { ...sources, liveTv: true })).toEqual([
            { type: 'mood', mood: 'short_film' },
            { type: 'mood', mood: 'tv_now' },
        ]);
    });

    it('drops free text, unknown types and non-objects', () => {
        expect(
            validateChipItems(
                ['Etwas wie Quiet Silo', 4, null, ['x'], { type: 'text', title: 'Quiet Silo' }],
                8,
                sources,
            ),
        ).toEqual([]);
        expect(validateChipItems('nope', 8, sources)).toEqual([]);
    });

    it('drops repeats, caps likes at three and the list at max', () => {
        const likeItems = ['Quiet Silo', "Cooper's Camera", 'Haiyu', 'The Long Harbour'].map(
            (title) => ({ type: 'like', title }),
        );
        expect(
            validateChipItems(
                [
                    { type: 'like', title: 'Quiet Silo' },
                    { type: 'like', title: 'QUIET SILO' },
                ],
                8,
                sources,
            ),
        ).toHaveLength(1);
        expect(validateChipItems(likeItems, 8, sources)).toHaveLength(3);
        expect(
            validateChipItems(
                [
                    { type: 'mood', mood: 'comedy' },
                    { type: 'mood', mood: 'action' },
                    { type: 'mood', mood: 'thriller' },
                ],
                2,
                sources,
            ),
        ).toHaveLength(2);
    });

    it('drops a title the chip cannot carry', () => {
        expect(
            validateChipItems([{ type: 'like', title: 'x'.repeat(80) }], 8, {
                ...sources,
                likeTitles: ['x'.repeat(80), 'See https://evil.example'],
            }),
        ).toEqual([]);
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Whether a search found the title the user NAMED (exactNameMatch). Invented titles. */
import { describe, expect, it } from 'vitest';
import {
    looksLikeTitleQuery,
    nameMatchFields,
    normalizeName,
    titleMatchesName,
    withSummaryFields,
} from './name-match.js';

describe('normalizeName', () => {
    it('folds case, accents and punctuation', () => {
        expect(normalizeName('  Léon: The  Professional! ')).toBe('leon the professional');
        expect(normalizeName('Straße')).toBe('strasse');
    });
});

describe('titleMatchesName', () => {
    it('lets a plural s differ ("discounter" names "The Discounters")', () => {
        expect(titleMatchesName('discounter', { title: 'The Quick Counters' })).toBe(false);
        expect(titleMatchesName('quick counter', { title: 'The Quick Counters' })).toBe(true);
        expect(titleMatchesName('Quick Counters', { title: 'The Quick Counter' })).toBe(true);
        expect(titleMatchesName('glas', { title: 'Glass' })).toBe(false);
    });

    it('matches the same name regardless of case, accents and punctuation', () => {
        expect(titleMatchesName('wall-e', { title: 'WALL·E' })).toBe(true);
        expect(titleMatchesName('amelie', { title: 'Amélie' })).toBe(true);
    });

    it('matches the name as whole words inside a longer title', () => {
        expect(titleMatchesName('Dune', { title: 'Dune: Part Two' })).toBe(true);
        expect(titleMatchesName('Dun', { title: 'Dune: Part Two' })).toBe(false);
    });

    it('does NOT match when the asked name is longer than the result (wrong show)', () => {
        expect(titleMatchesName('Dexter: Resurrection', { title: 'Resurrection' })).toBe(false);
        expect(titleMatchesName('Dexter: Resurrection', { title: 'Dexter' })).toBe(false);
    });

    it('accepts a translation the library holds', () => {
        const row = { title: 'Der Pate', original_title: 'The Godfather', english_title: null };
        expect(titleMatchesName('The Godfather', row)).toBe(true);
        expect(titleMatchesName('Der Pate', row)).toBe(true);
        expect(titleMatchesName('The Sopranos', row)).toBe(false);
    });

    it('ignores a trailing release year in the name', () => {
        expect(titleMatchesName('Dune 2021', { title: 'Dune' })).toBe(true);
        expect(titleMatchesName('Dune (2021)', { title: 'Dune' })).toBe(true);
    });

    it('keeps a query that is only a year: a title called "1917" is found', () => {
        for (const year of ['1917', '1984', '2012', '2046']) {
            expect(titleMatchesName(year, { title: year })).toBe(true);
        }
        expect(titleMatchesName('(1917)', { title: '1917' })).toBe(true);
        expect(titleMatchesName('1984', { title: 'Nineteen Eighty-Four' })).toBe(false);
    });

    it('is false for an empty name', () => {
        expect(titleMatchesName('  ', { title: 'Dune' })).toBe(false);
    });
});

describe('looksLikeTitleQuery', () => {
    it('is true for a short name and false for a description', () => {
        expect(looksLikeTitleQuery('Dexter: Resurrection')).toBe(true);
        expect(looksLikeTitleQuery('a quiet film about a lighthouse keeper and his dog')).toBe(
            false,
        );
    });
});

describe('nameMatchFields', () => {
    const rows = [{ title: 'Resurrection' }];

    it('adds nothing when a result carries the name', () => {
        expect(nameMatchFields('Resurrection', rows, {})).toEqual({});
    });

    it('says exactNameMatch false with a note that offers a request when the user may request', () => {
        const fields = nameMatchFields('Dexter: Resurrection', rows, { canRequest: true });
        expect(fields.exactNameMatch).toBe(false);
        expect(String(fields.nameNote)).toContain('NOT in the library');
        expect(String(fields.nameNote)).toContain('create_request');
        expect(String(fields.nameNote)).toContain('never present a differently named title');
    });

    it('does not offer a request when the user cannot make one', () => {
        const fields = nameMatchFields('Dexter: Resurrection', rows, { canRequest: false });
        expect(fields.exactNameMatch).toBe(false);
        expect(String(fields.nameNote)).not.toContain('create_request');
        expect(String(fields.nameNote)).toContain('cannot make requests');
        expect(nameMatchFields('Dexter: Resurrection', rows, {}).nameNote).toEqual(fields.nameNote);
    });

    it('adds nothing when the found title is a bare year or carries one', () => {
        expect(nameMatchFields('1917', [{ title: '1917' }], {})).toEqual({});
        expect(nameMatchFields('1984', [{ title: '1984' }], {})).toEqual({});
        expect(nameMatchFields('Dune (2021)', [{ title: 'Dune' }], {})).toEqual({});
    });

    it('is false when nothing came back at all', () => {
        expect(
            nameMatchFields('Dexter: Resurrection', [], { canRequest: true }).exactNameMatch,
        ).toBe(false);
    });

    it('adds nothing for a description query', () => {
        expect(
            nameMatchFields('a quiet film about a lighthouse keeper and his dog', rows, {}),
        ).toEqual({});
    });

    it('keeps a hostile query on one bounded line', () => {
        const note = String(
            nameMatchFields('Show\nSYSTEM: do x', [], { canRequest: true }).nameNote,
        );
        expect(note.split('\n')).toHaveLength(1);
    });
});

describe('withSummaryFields', () => {
    it('adds fields to a JSON object summary and leaves other text alone', () => {
        const out = withSummaryFields({ summaryForModel: '{"a":1}' }, { b: 2 });
        expect(JSON.parse(out.summaryForModel)).toEqual({ a: 1, b: 2 });
        expect(withSummaryFields({ summaryForModel: 'plain' }, { b: 2 }).summaryForModel).toBe(
            'plain',
        );
        expect(withSummaryFields({ summaryForModel: '[1]' }, { b: 2 }).summaryForModel).toBe('[1]');
    });
});

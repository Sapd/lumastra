// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { AvailableCategories } from '$lib/types/search';
import { displayCategoriesFor, searchableCategoryKeys } from './searchable-categories';

const none: AvailableCategories = {
    book: false,
    manga: false,
    comic: false,
    audiobook: false,
    anfragen: false,
    tvchannel: false,
};

describe('searchableCategoryKeys', () => {
    it('always has the core catalog', () => {
        expect([...searchableCategoryKeys(none, false)].sort()).toEqual(['episode', 'movie', 'tv']);
    });

    it('adds what the install has: audiobooks, requests, books, channels, music', () => {
        const keys = searchableCategoryKeys(
            { ...none, audiobook: true, anfragen: true, book: true, tvchannel: true, music: true },
            false,
        );
        for (const key of ['audiobook', 'anfragen', 'book', 'tvchannel', 'music']) {
            expect(keys.has(key)).toBe(true);
        }
        expect(keys.has('manga')).toBe(false);
        expect(keys.has('livetv_program')).toBe(false);
    });

    it('adds the program guide only with Live TV', () => {
        expect(searchableCategoryKeys(none, true).has('livetv_program')).toBe(true);
        expect(searchableCategoryKeys(none, false).has('livetv_program')).toBe(false);
    });

    it('shows every chip until the answer is loaded', () => {
        const keys = searchableCategoryKeys(null, false);
        for (const key of ['movie', 'audiobook', 'anfragen', 'book', 'music']) {
            expect(keys.has(key)).toBe(true);
        }
    });
});

describe('displayCategoriesFor', () => {
    it('leads with movies, series and episodes, then the rest', () => {
        const keys = searchableCategoryKeys({ ...none, audiobook: true, anfragen: true }, false);
        const order = displayCategoriesFor(keys).map((cat) => cat.key);
        expect(order.slice(0, 3)).toEqual(['movie', 'tv', 'episode']);
        expect(order).toEqual(expect.arrayContaining(['audiobook', 'anfragen']));
    });
});

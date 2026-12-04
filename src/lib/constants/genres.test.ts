// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { genreLabel } from './genres';

describe('genreLabel', () => {
    it('names TMDB movie and TV genres from the messages', () => {
        expect(genreLabel(99, 'x')).toBe('Documentary');
        expect(genreLabel(10765, 'x')).toBe('Sci-Fi & Fantasy');
        expect(genreLabel(10759, 'x')).toBe('Action & Adventure');
    });

    it("keeps the server's name for an unknown or missing id", () => {
        expect(genreLabel(424242, 'Anime')).toBe('Anime');
        expect(genreLabel(undefined, 'Anime')).toBe('Anime');
        expect(genreLabel(null, 'Anime')).toBe('Anime');
    });
});

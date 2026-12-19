// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { normalizeGenreIds } from './genre-ids.js';

describe('normalizeGenreIds', () => {
    it('keeps a bare id array', () => {
        expect(normalizeGenreIds([99, 18])).toEqual([99, 18]);
    });
    it('unwraps TMDB {id,name} objects (was "[object Object]" in Trends cards)', () => {
        expect(normalizeGenreIds([{ id: 99, name: 'Documentary' }])).toEqual([99]);
    });
    it('drops junk and tolerates non-arrays', () => {
        expect(normalizeGenreIds([{ name: 'x' }, null, '28', 'Drama'])).toEqual([28]);
        expect(normalizeGenreIds(undefined)).toEqual([]);
    });
});

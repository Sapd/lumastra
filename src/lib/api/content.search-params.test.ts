// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.fn();
vi.mock('./client.js', () => ({
    apiGet: (...args: unknown[]) => apiGet(...args),
    apiPost: vi.fn(),
    apiPut: vi.fn(),
    apiDelete: vi.fn(),
}));

import { search } from './content';

const paramsOfLastCall = (): Record<string, unknown> =>
    (apiGet.mock.calls[apiGet.mock.calls.length - 1][2] as { params: Record<string, unknown> })
        .params;

describe('search() request parameters', () => {
    beforeEach(() => apiGet.mockReset().mockResolvedValue({ data: { items: [] } }));

    it('sends only the query, types and limit by default', () => {
        void search('amber', { types: 'movie,series', limit: 16 });
        expect(paramsOfLastCall()).toMatchObject({ q: 'amber', types: 'movie,series', limit: 16 });
        expect(paramsOfLastCall().fulltext).toBeUndefined();
        expect(paramsOfLastCall().genres).toBeUndefined();
    });

    it('sends the full-text flag (descriptions toggle) as a string', () => {
        void search('amber', { fulltext: true });
        expect(paramsOfLastCall().fulltext).toBe('true');
        void search('amber', { fulltext: false });
        expect(paramsOfLastCall().fulltext).toBe('false');
    });

    it('sends the operators like the ⌘F search did: year range, rating, comma-joined genres and exclusions', () => {
        void search('*', {
            operators: {
                yearMin: 2020,
                yearMax: 2024,
                ratingMin: 8,
                genres: ['action', 'drama'],
                exclude: ['horror'],
            },
        });
        expect(paramsOfLastCall()).toMatchObject({
            q: '*',
            yearMin: 2020,
            yearMax: 2024,
            ratingMin: 8,
            genres: 'action,drama',
            exclude: 'horror',
        });
    });

    it('leaves empty operator lists out', () => {
        void search('amber', { operators: { genres: [], exclude: [] } });
        expect(paramsOfLastCall().genres).toBeUndefined();
        expect(paramsOfLastCall().exclude).toBeUndefined();
    });
});

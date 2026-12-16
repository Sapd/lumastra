// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
    filterRequestSearchResults,
    isExcludedFromRequestSearch,
    isRequestableMediaType,
    seerrSearchStatus,
} from './request-search-exclusion.js';
import { transformJellyseerrToMediaItem } from '../transformers.js';
import type { JellyseerrSearchResult } from '../jellyseerr.js';

describe('isExcludedFromRequestSearch', () => {
    const statuses = [undefined, 1, 2, 3, 4, 5, 6, 7];

    it.each(['movie', 'tv'])('hides a Seerr-available %s whatever the library has', (type) => {
        expect(isExcludedFromRequestSearch({ mediaType: type, status: 5 }, false)).toBe(true);
        expect(isExcludedFromRequestSearch({ mediaType: type, status: 5 }, true)).toBe(true);
    });

    it.each(statuses.filter((s) => s !== 5))(
        'keeps a %s-status title the library does not have',
        (status) => {
            expect(isExcludedFromRequestSearch({ mediaType: 'movie', status }, false)).toBe(false);
            expect(isExcludedFromRequestSearch({ mediaType: 'tv', status }, false)).toBe(false);
        },
    );

    it.each(statuses)('hides a library movie at status %s', (status) => {
        expect(isExcludedFromRequestSearch({ mediaType: 'movie', status }, true)).toBe(true);
    });

    it.each([undefined, 1, 6, 7])('hides a library series at status %s', (status) => {
        expect(isExcludedFromRequestSearch({ mediaType: 'tv', status }, true)).toBe(true);
    });

    it.each([2, 3, 4])('keeps a library series at open/partial status %s', (status) => {
        expect(isExcludedFromRequestSearch({ mediaType: 'tv', status }, true)).toBe(false);
    });
});

describe('Seerr search payload', () => {
    // Shape of Seerr's GET /api/v1/search: availability lives in mediaInfo.status.
    const payload = [
        { id: 1, mediaType: 'movie', title: 'Owned film', mediaInfo: { id: 9, status: 1 } },
        { id: 2, mediaType: 'movie', title: 'Seerr has it', mediaInfo: { id: 10, status: 5 } },
        { id: 3, mediaType: 'tv', name: 'Open request', mediaInfo: { id: 11, status: 2 } },
        { id: 4, mediaType: 'tv', name: 'Missing seasons', mediaInfo: { id: 12, status: 4 } },
        { id: 5, mediaType: 'movie', title: 'Never seen by Seerr' },
        { id: 6, mediaType: 'person', name: 'An actor' },
    ] as unknown as Array<
        JellyseerrSearchResult & { mediaType: 'movie' | 'tv' | 'person' }
    >;

    it('reads the nested status, falling back to a top-level one', () => {
        expect(seerrSearchStatus({ mediaInfo: { status: 3 } })).toBe(3);
        expect(seerrSearchStatus({ status: 2 })).toBe(2);
        expect(seerrSearchStatus({ status: 2, mediaInfo: { status: 5 } })).toBe(5);
        expect(seerrSearchStatus({})).toBeUndefined();
    });

    it('recognises movie and tv only', () => {
        expect(payload.filter((r) => isRequestableMediaType(r.mediaType)).map((r) => r.id)).toEqual(
            [1, 2, 3, 4, 5],
        );
    });

    it('hides owned and Seerr-available titles and keeps the rest', () => {
        const kept = filterRequestSearchResults(
            payload.filter((r) => isRequestableMediaType(r.mediaType)),
            new Set(['1:movie', '3:tv', '4:tv']),
        );
        expect(kept.map((r) => r.id)).toEqual([3, 4, 5]);
    });

    it('matches the library by id and media type', () => {
        const kept = filterRequestSearchResults(
            [
                { id: 3, mediaType: 'tv' },
                { id: 3, mediaType: 'movie' },
            ],
            new Set(['3:movie']),
        );
        expect(kept).toEqual([{ id: 3, mediaType: 'tv' }]);
    });

    it('turns the nested status into the request state on the media item', () => {
        const items = transformJellyseerrToMediaItem(payload);
        const byTitle = Object.fromEntries(items.map((i) => [i.title, i.requestStatus]));
        expect(byTitle['Open request']).toBe('pending');
        expect(byTitle['Missing seasons']).toBe('partially_available');
        expect(byTitle['Owned film']).toBe('unknown');
        expect(byTitle['Never seen by Seerr']).toBeUndefined();
        expect(items.map((i) => i.title)).not.toContain('An actor');
    });
});

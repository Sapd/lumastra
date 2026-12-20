// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import {
    lastSegment,
    libraryDisplayPreferencesId,
    MEDIA_TYPE_TO_COLLECTION,
} from './library-views-utils';

describe('lastSegment', () => {
    it('returns last segment of a normal path', () => {
        expect(lastSegment('/data/media/movies')).toBe('movies');
    });

    it('handles trailing slash', () => {
        expect(lastSegment('/data/media/movies/')).toBe('movies');
    });

    it('returns single segment path as-is', () => {
        expect(lastSegment('movies')).toBe('movies');
    });

    it('returns the full path as fallback for empty string', () => {
        // split('/').filter(Boolean) = [] for '', so segments[last-1] is undefined
        // fallback is the original path ''
        expect(lastSegment('')).toBe('');
    });

    it('handles deeply nested path', () => {
        expect(lastSegment('/a/b/c/d/e')).toBe('e');
    });
});

describe('MEDIA_TYPE_TO_COLLECTION', () => {
    it('maps movie to movies', () => {
        expect(MEDIA_TYPE_TO_COLLECTION['movie']).toBe('movies');
    });

    it('maps tv to tvshows', () => {
        expect(MEDIA_TYPE_TO_COLLECTION['tv']).toBe('tvshows');
    });

    it('maps music to music', () => {
        expect(MEDIA_TYPE_TO_COLLECTION['music']).toBe('music');
    });

    it('has no audiobook entry — excluded from /j library views (no playback path)', () => {
        expect(MEDIA_TYPE_TO_COLLECTION['audiobook']).toBeUndefined();
    });

    it('maps anime to tvshows', () => {
        expect(MEDIA_TYPE_TO_COLLECTION['anime']).toBe('tvshows');
    });
});

describe('libraryDisplayPreferencesId', () => {
    it('is the id in Jellyfin "N" format: 32 lowercase hex, no hyphens', () => {
        expect(libraryDisplayPreferencesId('0F8B3C2A-1D4E-4B5F-9A6C-7D8E9F0A1B2C')).toBe(
            '0f8b3c2a1d4e4b5f9a6c7d8e9f0a1b2c',
        );
    });
});

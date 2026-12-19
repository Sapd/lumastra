// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { parseFolderIdTags } from './folder-identity-audit.service.js';

describe('parseFolderIdTags', () => {
    it('reads imdb, tmdb and tvdb tags in the Jellyfin, Plex and curly styles', () => {
        expect(parseFolderIdTags('Harbor Lights (2016) [imdbid-tt1000001]')).toEqual({
            imdb: 'tt1000001',
        });
        expect(parseFolderIdTags('Harbor Lights {imdb-tt1000001} {tmdb-42}')).toEqual({
            imdb: 'tt1000001',
            tmdb: '42',
        });
        expect(parseFolderIdTags('Harbor Lights (2016) [tmdbid=42] [tvdbid_77]')).toEqual({
            tmdb: '42',
            tvdb: '77',
        });
    });

    it('returns nothing for a plain folder name', () => {
        expect(parseFolderIdTags('Harbor Lights (2016)')).toEqual({});
    });
});

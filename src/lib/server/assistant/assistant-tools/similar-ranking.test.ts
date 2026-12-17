// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { MetadataCandidateRow } from '../../database/queries/assistant-similar.queries.js';
import {
    contentTags,
    rankByMetadataOverlap,
    unwatchedFirst,
    withinRuntime,
} from './similar-ranking.js';

function cand(title: string, extra: Partial<MetadataCandidateRow> = {}): MetadataCandidateRow {
    return {
        media_id: title,
        primary_ext_id: title,
        title,
        media_type: 'tv',
        genre_names: [],
        tag_names: [],
        ...extra,
    } as MetadataCandidateRow;
}

const source = {
    mediaType: 'tv',
    genres: ['comedy', 'drama'],
    tags: ['workplace', 'mockumentary'],
};

describe('contentTags', () => {
    it('drops format and release tags and normalises spelling', () => {
        expect(
            contentTags(['Blu-ray', 'dvd', 'trailer', 'Time_Travel', 'collection', 'heist']),
        ).toEqual(['time travel', 'heist']);
    });
});

describe('rankByMetadataOverlap', () => {
    it('ranks shared genres AND tags above a genre-only match', () => {
        const ranked = rankByMetadataOverlap(source, [
            cand('Genre Only', { genre_names: ['comedy', 'drama'] }),
            cand('Both', {
                genre_names: ['comedy'],
                tag_names: ['workplace', 'mockumentary'],
            }),
        ]);
        expect(ranked.map((r) => r.row.title)).toEqual(['Both', 'Genre Only']);
        expect(ranked[0].sharedTags).toEqual(['workplace', 'mockumentary']);
    });

    it('ignores format tags and drops candidates sharing nothing', () => {
        const ranked = rankByMetadataOverlap({ ...source, tags: ['dvd'].concat(source.tags) }, [
            cand('Format Only', { tag_names: ['dvd', 'blu-ray'] }),
            cand('Nothing', { genre_names: ['western'] }),
            cand('Theme', { tag_names: ['mockumentary'] }),
        ]);
        expect(ranked.map((r) => r.row.title)).toEqual(['Theme']);
    });

    it('halves children titles the source is not about (Firefly vs kids films)', () => {
        const space = {
            mediaType: 'tv',
            genres: ['sci-fi', 'drama', 'action'],
            tags: ['space western'],
        };
        const ranked = rankByMetadataOverlap(space, [
            cand('Kids Space', {
                media_type: 'movie',
                genre_names: ['animation', 'family', 'sci-fi', 'action'],
                tag_names: ['space western'],
            }),
            cand('Grown Up Space', {
                genre_names: ['drama', 'sci-fi'],
                tag_names: ['space western'],
            }),
        ]);
        expect(ranked[0].row.title).toBe('Grown Up Space');
        // A family source keeps family candidates in play.
        const fam = rankByMetadataOverlap({ ...space, genres: ['family', 'sci-fi'] }, [
            cand('Kids Space', { genre_names: ['family', 'sci-fi'], tag_names: ['space western'] }),
        ]);
        expect(fam[0].score).toBeGreaterThan(0.6);
    });

    it('prefers the same media type, then the better reviewed on a tie', () => {
        const ranked = rankByMetadataOverlap(source, [
            cand('Mediocre', { genre_names: ['comedy', 'drama'], rt_rating: 40 }),
            cand('Acclaimed', { genre_names: ['comedy', 'drama'], rt_rating: 95 }),
            cand('A Film', {
                media_type: 'movie',
                genre_names: ['comedy', 'drama'],
                rt_rating: 99,
            }),
        ]);
        expect(ranked.map((r) => r.row.title)).toEqual(['Acclaimed', 'Mediocre', 'A Film']);
    });
});

describe('unwatchedFirst', () => {
    it('moves unwatched up, keeps order inside each group and still fills the limit', () => {
        const rows = [
            { id: 1, watched: true },
            { id: 2, watched: false },
            { id: 3, watched: true },
            { id: 4, watched: null },
        ];
        expect(unwatchedFirst(rows, 3).map((r) => r.id)).toEqual([2, 4, 1]);
        expect(unwatchedFirst(rows, 10).map((r) => r.id)).toEqual([2, 4, 1, 3]);
    });
});

describe('withinRuntime', () => {
    it('keeps titles up to the limit and those with unknown length', () => {
        const rows = [
            { id: 'short', runtime_minutes: 95 },
            { id: 'long', runtime_minutes: 140 },
            { id: 'unknown', runtime_minutes: null },
        ];
        expect(withinRuntime(rows, 120).map((r) => r.id)).toEqual(['short', 'unknown']);
        expect(withinRuntime(rows)).toBe(rows);
    });
});

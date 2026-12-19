// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** The rules of the poster row. Example titles are invented. */
import { describe, expect, it } from 'vitest';
import type { HomeChip, HomeTile } from '$lib/schemas/assistant-ui.js';
import { chipsUnderTiles, tileEpisodeCode, tileTitle } from './box-tiles';

const card = (id: string, title: string, episode = false) =>
    ({
        externalIds: { internal: id },
        title,
        mediaType: 'series',
        overview: '',
        genres: [],
        isAvailable: true,
        canRequest: false,
        actionUrl: '/watch/e-1',
        actionType: 'watch',
        ...(episode
            ? {
                  episode: {
                      id: 'e-1',
                      seriesTitle: 'The Long Harbour',
                      seasonNumber: 3,
                      episodeNumber: 5,
                  },
              }
            : {}),
    }) as never;

const tile = (kind: HomeTile['kind'], id: string, title: string, episode = false): HomeTile => ({
    kind,
    movie: card(id, title, episode),
});

const resolved = (text: string, id: string): HomeChip => ({
    kind: 'resolved',
    text,
    answer: 'An answer.',
    ui: [{ type: 'cards', layout: 'list', items: [card(id, text)] }],
});

describe('tile text', () => {
    it('names the series of an episode card and gives its code', () => {
        const t = tile('continue', 's-1', 'The Long Harbour S3E5: Tides', true);
        expect(tileTitle(t)).toBe('The Long Harbour');
        expect(tileEpisodeCode(t)).toBe('S3E5');
    });

    it('uses the card title and no code for a pick', () => {
        const t = tile('pick', 'm-1', 'Seashell Winter');
        expect(tileTitle(t)).toBe('Seashell Winter');
        expect(tileEpisodeCode(t)).toBeNull();
    });
});

describe('chipsUnderTiles', () => {
    const tiles = [
        tile('continue', 's-1', 'The Long Harbour S3E5', true),
        tile('new', 's-2', 'Quillon Harbour'),
    ];
    const week = resolved("What's out this week?", 'none');
    const fixed: HomeChip = { kind: 'fixed', key: 'surprise_me' };

    it('drops the chips that name a title a tile shows, keeps the rest', () => {
        const chips: HomeChip[] = [
            resolved('Continue The Long Harbour · S3E5', 's-1'),
            resolved('Quillon Harbour: new episode Friday', 's-2'),
            week,
            { kind: 'history', template: 'similar', title: 'The Long Harbour' },
            fixed,
        ];
        expect(chipsUnderTiles(chips, tiles)).toEqual([chips[2], chips[3], chips[4]]);
    });

    it('drops the plain "continue" chip of a shown series, however it is cased', () => {
        const chips: HomeChip[] = [
            { kind: 'history', template: 'continue', title: 'the long harbour' },
            fixed,
        ];
        expect(chipsUnderTiles(chips, tiles)).toEqual([fixed]);
    });

    it('drops an AI chip about a series a continue or new tile shows, but keeps "Something like" it', () => {
        const chips: HomeChip[] = [
            { kind: 'ai', text: 'Where was I in Quillon Harbour?' },
            { kind: 'ai', text: 'Wie geht es bei The Long Harbour weiter?' },
            { kind: 'ai', text: 'Something like Quillon Harbour' },
            { kind: 'ai', text: 'Etwas wie The Long Harbour' },
        ];
        expect(chipsUnderTiles(chips, tiles)).toEqual([chips[2], chips[3]]);
    });

    it('keeps four chips at most', () => {
        const chips: HomeChip[] = [1, 2, 3, 4, 5].map((n) => ({ kind: 'ai', text: `Chip ${n}` }));
        expect(chipsUnderTiles(chips, tiles)).toHaveLength(4);
    });

    it('leaves the chips alone without a row (fewer than two tiles)', () => {
        const chips: HomeChip[] = [
            resolved('Continue The Long Harbour · S3E5', 's-1'),
            ...([1, 2, 3, 4, 5].map((n) => ({ kind: 'ai', text: `Chip ${n}` })) as HomeChip[]),
        ];
        expect(chipsUnderTiles(chips, [tiles[0]])).toBe(chips);
        expect(chipsUnderTiles(chips, [])).toBe(chips);
    });
});

describe('the curated list chip under the poster row', () => {
    const listChip: HomeChip = { kind: 'history', template: 'list_new', title: 'Harbour Plus' };
    const tiles = [tile('pick', 'm-1', 'Seashell Winter'), tile('new', 'm-2', 'Quillon Harbour')];

    it('stays under the row, after the history chips', () => {
        const chips: HomeChip[] = [
            { kind: 'history', template: 'similar', title: 'Seashell Winter' },
            listChip,
            { kind: 'fixed', key: 'what_to_watch' },
        ];
        expect(chipsUnderTiles(chips, tiles)).toEqual(chips);
    });

    it('counts toward the four chips kept under the row', () => {
        const chips: HomeChip[] = [
            { kind: 'history', template: 'similar', title: 'A' },
            { kind: 'history', template: 'new_this_week' },
            { kind: 'ai', text: 'One' },
            { kind: 'ai', text: 'Two' },
            listChip,
        ];
        expect(chipsUnderTiles(chips, tiles)).toHaveLength(4);
        expect(chipsUnderTiles(chips, tiles)).not.toContainEqual(listChip);
    });
});

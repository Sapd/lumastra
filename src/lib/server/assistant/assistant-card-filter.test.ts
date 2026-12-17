// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Cards follow the titles the answer links. Example titles are invented. */
import { describe, expect, it } from 'vitest';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
import type { AssistantUiBlock } from '$lib/schemas/assistant-ui.js';
import {
    filterCardsByText,
    likeSubject,
    refsInText,
    withFilteredCards,
} from './assistant-card-filter.js';

function card(title: string, ext: string, mediaType: 'movie' | 'series' = 'series') {
    return {
        externalIds: { internal: `uuid-${ext}`, tmdb: ext },
        title,
        mediaType,
        overview: '',
        genres: [],
        isAvailable: true,
        canRequest: false,
        actionUrl: `/watch/uuid-${ext}`,
        actionType: 'watch',
    } as RecommendedMovie;
}
const silo = card('Quiet Silo', '11', 'series');
const paw = card('Paw Pals', '22', 'series');
const empress = card('The Empress', '33', 'series');
const lamp = card('Lamp Keepers', '44', 'movie');

describe('refsInText', () => {
    it('lists linked refs in order without repeats', () => {
        expect(
            refsInText('[A](ref:44:movie) then [B](ref:11:series), again [A](ref:44:movie).'),
        ).toEqual(['44:movie', '11:series']);
    });
    it('ignores ordinary links', () => {
        expect(refsInText('[x](https://example.org)')).toEqual([]);
    });
});

describe('filterCardsByText: titles written without a link', () => {
    const noir = card('Midnight Noir', '55', 'movie');
    it('keeps the cards of the titles the answer names, in text order', () => {
        const text = 'Tonight: **Lamp Keepers**, or maybe **Quiet Silo**. Midnight Noir is darker.';
        expect(filterCardsByText([silo, paw, empress, lamp, noir], text)).toEqual([
            lamp,
            silo,
            noir,
        ]);
    });
    it('names an episode card by its series', () => {
        const episode = {
            ...card('Quiet Silo S01E02: Pilot', '11', 'series'),
            episode: {
                id: 'ep-1',
                seriesTitle: 'Quiet Silo',
                seasonNumber: 1,
                episodeNumber: 2,
                title: 'Pilot',
            },
        } as RecommendedMovie;
        expect(filterCardsByText([paw, episode], 'New: Quiet Silo is back.')).toEqual([episode]);
    });
    it('matches whole words in the written case only', () => {
        const text = 'The paw pals are not here, and quiet silo neither.';
        expect(filterCardsByText([silo, paw], text)).toEqual([silo, paw]);
    });
    it("ignores a link on the asked title that carries another title's ref", () => {
        const text =
            'Like [Asked Show](ref:11:series) are **Paw Pals** and **The Empress** (Quiet Silo is the other).';
        expect(
            filterCardsByText(
                [silo, paw, empress],
                text,
                'Something like Asked Show, das ich noch nicht kenne',
            ),
        ).toEqual([paw, empress, silo]);
    });
});

describe('filterCardsByText', () => {
    it('keeps only the linked cards, in text order', () => {
        const text = 'Try [Lamp Keepers](ref:44:movie) and [Quiet Silo](ref:11:series).';
        expect(filterCardsByText([silo, paw, empress, lamp], text)).toEqual([lamp, silo]);
    });

    it('drops cards the text does not mention (unrelated PAW card under a Silo answer)', () => {
        expect(filterCardsByText([paw, silo], 'See [Quiet Silo](ref:11:series).')).toEqual([silo]);
    });

    it("keeps today's cards when the text links no title", () => {
        expect(filterCardsByText([silo, paw], 'You are on episode 4.')).toEqual([silo, paw]);
    });

    it('takes a linked title from the pool when show_cards did not include it', () => {
        expect(filterCardsByText([silo], '[Lamp Keepers](ref:44:movie)', '', [lamp])).toEqual([
            lamp,
        ]);
    });

    it('matches an episode card by its episode ref', () => {
        const ep = { ...silo, actionUrl: '/watch/ep-9', title: 'Quiet Silo S1E4' };
        expect(filterCardsByText([silo, ep], '[x](ref:episode:ep-9)')).toEqual([ep]);
    });

    it('shows one tile when show_cards and the pool carry the same title as different objects', () => {
        const twin = { ...silo };
        expect(filterCardsByText([silo], '[Quiet Silo](ref:11:series)', '', [twin])).toEqual([
            silo,
        ]);
        expect(filterCardsByText([], '[Quiet Silo](ref:11:series)', '', [silo, twin])).toHaveLength(
            1,
        );
    });

    it('does not match an episode card by its series ref', () => {
        const ep = { ...silo, actionUrl: '/watch/ep-9', title: 'Quiet Silo S1E4' };
        expect(filterCardsByText([ep, silo], '[Quiet Silo](ref:11:series)')).toEqual([silo]);
        expect(filterCardsByText([silo], '[x](ref:11:series)', '', [ep])).toEqual([silo]);
    });

    it('drops the title the user asked "something like" about', () => {
        const text = 'Like it: [Quiet Silo](ref:11:series).';
        expect(filterCardsByText([empress, silo], text, 'Something like The Empress', [])).toEqual([
            silo,
        ]);
        expect(
            filterCardsByText([empress, silo], 'No links.', 'something like The Empress?'),
        ).toEqual([silo]);
        expect(filterCardsByText([empress, silo], 'Hm.', 'Etwas wie The Empress', [])).toEqual([
            silo,
        ]);
    });

    it('never invents a card for a ref without one', () => {
        expect(filterCardsByText([silo], '[Ghost](ref:99:movie)')).toEqual([silo]);
    });
});

describe('likeSubject', () => {
    it('finds the subject or null', () => {
        expect(likeSubject('Where am I in Quillon Harbour?')).toBeNull();
        expect(likeSubject('something similar to The Empress!')).toBe('the empress');
    });
});

describe('withFilteredCards', () => {
    const group = (items: RecommendedMovie[]): AssistantUiBlock => ({
        type: 'cards',
        layout: 'list',
        items,
    });
    const follow: AssistantUiBlock = { type: 'followups', chips: ['More'] };

    it('puts the filtered cards in the first group and drops later groups', () => {
        expect(withFilteredCards([group([paw]), follow, group([silo])], [silo])).toEqual([
            group([silo]),
            follow,
        ]);
    });
    it('removes card groups when no card is left', () => {
        expect(withFilteredCards([group([paw]), follow], [])).toEqual([follow]);
    });
});

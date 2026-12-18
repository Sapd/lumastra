// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Cards follow the titles the answer links. Example titles are invented. */
import { describe, expect, it } from 'vitest';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
import type { AssistantUiBlock } from '$lib/schemas/assistant-ui.js';
import {
    filterCardsByText,
    likeSubject,
    likeTitle,
    similarToHint,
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
    it('names an episode card by its code or title, not by its series alone', () => {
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
        expect(filterCardsByText([paw, episode], 'New: Quiet Silo S1E2 is back.')).toEqual([
            episode,
        ]);
        expect(filterCardsByText([paw, episode], 'New: "Pilot" of Quiet Silo.')).toEqual([episode]);
        expect(
            filterCardsByText([paw, episode], 'New: Quiet Silo is back.', '', [], {
                unnamedEpisodes: 'drop',
            }),
        ).toEqual([paw]);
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

    it('keeps up to three surfaced cards when the text only says "the ones shown" and links just the asked title', () => {
        const asked = card('Hollow Silo', '99', 'series');
        const text =
            "The closest options are the three I've shown. [Hollow Silo](ref:99:series) itself is already watched.";
        expect(
            filterCardsByText(
                [paw, empress, lamp, silo],
                text,
                'Something like Hollow Silo that I have not seen',
                [asked],
            ),
        ).toEqual([paw, empress, lamp]);
    });

    it('does not show the asked title when it is the only one the text names', () => {
        const asked = card('Hollow Silo', '99', 'series');
        expect(
            filterCardsByText(
                [asked],
                '[Hollow Silo](ref:99:series) is watched.',
                'Something like Hollow Silo',
            ),
        ).toEqual([]);
    });

    it('caps unnamed movie and series cards at three but keeps unnamed episode cards the caller keeps', () => {
        const episode = {
            ...card('Paw Pals S01E02: Pilot', '22', 'series'),
            episode: {
                id: 'ep-1',
                seriesTitle: 'Paw Pals',
                seasonNumber: 1,
                episodeNumber: 2,
                title: 'Pilot',
            },
        } as RecommendedMovie;
        const four = [silo, paw, empress, lamp];
        expect(filterCardsByText(four, 'Nothing named here.')).toEqual([silo, paw, empress]);
        expect(filterCardsByText([episode, ...four], 'Nothing named here.')).toEqual([
            episode,
            silo,
            paw,
            empress,
        ]);
        expect(
            filterCardsByText([episode, ...four], 'Nothing named here.', '', [], {
                unnamedEpisodes: 'drop',
            }),
        ).toEqual([silo, paw, empress]);
    });

    it('takes a linked title from the pool when show_cards did not include it', () => {
        expect(filterCardsByText([silo], '[Lamp Keepers](ref:44:movie)', '', [lamp])).toEqual([
            lamp,
        ]);
    });

    it('drops an episode card the text contradicts with another code after the series name', () => {
        const ep = {
            ...card('Moonlit Harbour', '55'),
            actionUrl: '/watch/ep-9',
            episode: {
                seriesTitle: 'Moonlit Harbour',
                seasonNumber: 4,
                episodeNumber: 9,
                title: 'Lost at Sea',
            },
        } as RecommendedMovie;
        const text = '[Moonlit Harbour](ref:episode:ep-9) S04E10 "Exit Row" airs today.';
        expect(filterCardsByText([ep], text)).toEqual([]);
        expect(
            filterCardsByText([ep], 'Moonlit Harbour S04E10 airs today.', '', [], {
                unnamedEpisodes: 'keep',
            }),
        ).toEqual([]);
        expect(filterCardsByText([ep], '[Moonlit Harbour](ref:episode:ep-9) S04E09 airs.')).toEqual(
            [ep],
        );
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

describe('one card per written title', () => {
    const invitationA = card('The Visitation', '61', 'movie');
    const invitationB = card('The Visitation', '62', 'movie');
    const officeUk = card('Desk Jockeys', '71', 'series');
    const officeUs = card('Desk Jockeys', '72', 'series');
    const officeAu = card('Desk Jockeys', '73', 'series');

    it('a linked item wins over another with the same title', () => {
        const out = filterCardsByText(
            [invitationA, invitationB],
            'Try [The Visitation](ref:62:movie), a slow burner.',
        );
        expect(out).toEqual([invitationB]);
    });

    it('a title written without a link picks one item only', () => {
        expect(
            filterCardsByText([officeUk, officeUs, officeAu], 'Closest is **Desk Jockeys**.'),
        ).toEqual([officeUk]);
    });

    it('never repeats an id when the pool repeats a card', () => {
        const out = filterCardsByText([officeUs, officeUs], 'Desk Jockeys [x](ref:72:series)', '', [
            officeUs,
        ]);
        expect(out).toEqual([officeUs]);
    });

    it('keeps two linked items with different titles', () => {
        expect(
            filterCardsByText(
                [invitationA, officeUk],
                '[Desk Jockeys](ref:71:series) and [The Visitation](ref:61:movie)',
            ),
        ).toEqual([officeUk, invitationA]);
    });
});

describe('cards of a calendar answer follow the text', () => {
    const episode = (series: string, ext: string, n: number) =>
        ({
            ...card(`${series} S01E0${n}: Pilot`, ext, 'series'),
            actionUrl: `/watch/ep-${ext}-${n}`,
            episode: {
                id: `ep-${ext}-${n}`,
                seriesTitle: series,
                seasonNumber: 1,
                episodeNumber: n,
            },
        }) as RecommendedMovie;
    const harbour1 = episode('Harbour Lights', '81', 1);
    const harbour2 = episode('Harbour Lights', '81', 2);
    const meadow = episode('Meadow Court', '82', 1);

    it('drops episode cards of series the text does not name', () => {
        const text = 'Only Orchard Nights airs next week, on Monday.';
        expect(filterCardsByText([meadow], text, '', [], { unnamedEpisodes: 'drop' })).toEqual([]);
        expect(filterCardsByText([meadow], text)).toEqual([meadow]);
    });

    it('keeps one card for a linked episode, not every episode of its series', () => {
        const text = `[Harbour Lights](ref:episode:ep-81-1) has a new episode.`;
        const out = filterCardsByText([harbour1, harbour2, meadow], text);
        expect(out).toEqual([harbour1]);
    });
});

describe('filterCardsByText: episode cards need their episode named', () => {
    function episodeCard(series: string, ext: string, season: number, ep: number, title: string) {
        return {
            ...card(`${series} S${season}E${ep}: ${title}`, ext, 'series'),
            actionUrl: `/watch/ep-${ext}-${season}-${ep}`,
            episode: {
                id: `ep-${ext}-${season}-${ep}`,
                seriesTitle: series,
                seasonNumber: season,
                episodeNumber: ep,
                title,
            },
        } as RecommendedMovie;
    }
    const older = episodeCard('Quiet Silo', '11', 38, 11, 'Old Harbour');
    const named = episodeCard('Quiet Silo', '11', 38, 12, 'Lantern Night');
    const drop = { unnamedEpisodes: 'drop' } as const;

    it('shows no card of an older sibling when the named episode is not in the library', () => {
        const text = 'Next: **Quiet Silo** S38E12 airs on Monday.';
        expect(filterCardsByText([older], text, '', [], drop)).toEqual([]);
    });

    it('keeps the card of the episode the text names and no sibling', () => {
        const text = 'Quiet Silo S38E12 is out.';
        expect(filterCardsByText([older, named], text, '', [], drop)).toEqual([named]);
    });

    it.each([
        'Quiet Silo S38E12',
        'Quiet Silo, Staffel 38, Folge 12',
        'Quiet Silo Season 38 Episode 12',
        'Quiet Silo s38e12',
        'Quiet Silo 38x12',
    ])('reads the code in "%s"', (text) => {
        expect(filterCardsByText([older, named], text, '', [], drop)).toEqual([named]);
    });

    it('reads a short code and does not mistake E5 for E50', () => {
        const e5 = episodeCard('Quiet Silo', '11', 3, 5, 'Five');
        const e50 = episodeCard('Quiet Silo', '11', 3, 50, 'Fifty');
        expect(filterCardsByText([e50, e5], 'Quiet Silo S3E5 tonight', '', [], drop)).toEqual([e5]);
        expect(filterCardsByText([e50, e5], 'Quiet Silo S3E50 tonight', '', [], drop)).toEqual([
            e50,
        ]);
    });

    it('names an episode by its own title', () => {
        expect(
            filterCardsByText([older, named], 'Watch "Lantern Night" next.', '', [], drop),
        ).toEqual([named]);
    });

    it('needs the series named when the code could belong to another series', () => {
        const other = episodeCard('Paw Pals', '22', 38, 12, 'Other Day');
        expect(filterCardsByText([named, other], 'Paw Pals S38E12.', '', [], drop)).toEqual([
            other,
        ]);
    });

    it('still keeps an episode linked by its ref', () => {
        expect(
            filterCardsByText(
                [older, named],
                '[Neue Folge](ref:episode:ep-11-38-12)',
                '',
                [],
                drop,
            ),
        ).toEqual([named]);
    });
});

describe('filterCardsByText: a short title inside a longer mentioned title', () => {
    const brotherhood = card('Fullmetal Alchemist: Brotherhood', '71');
    const plain = card('Fullmetal Alchemist', '72');
    it('does not count the shorter title as mentioned', () => {
        const text = 'Try **Fullmetal Alchemist: Brotherhood** if you liked it.';
        expect(filterCardsByText([plain, brotherhood], text)).toEqual([brotherhood]);
    });
    it('counts the shorter title when it is also written on its own', () => {
        const text = 'Fullmetal Alchemist: Brotherhood is better than Fullmetal Alchemist.';
        expect(filterCardsByText([plain, brotherhood], text)).toEqual([brotherhood, plain]);
    });
});

describe('likeTitle', () => {
    it('finds the title after wie / like and cuts a following clause', () => {
        expect(likeTitle('Ein Anime wie Hunter x Hunter, den ich noch nicht kenne')).toBe(
            'Hunter x Hunter',
        );
        expect(likeTitle('Something like Quiet Silo that I have not seen')).toBe('Quiet Silo');
        expect(likeTitle('Ein Film wie Lamp Keepers den ich nicht kenne')).toBe('Lamp Keepers');
        expect(likeTitle('Serien ähnlich wie Paw Pals?')).toBe('Paw Pals');
    });
    it('names nothing for ordinary questions', () => {
        expect(likeTitle('Wie viele Folgen hat Paw Pals?')).toBeNull();
        expect(likeTitle('Wie ist das Wetter')).toBeNull();
        expect(likeTitle('Something like a funny comedy')).toBeNull();
        expect(similarToHint('What is new?')).toBeNull();
        expect(similarToHint('Anime like Paw Pals')).toContain('similar_to');
    });
});

describe('filterCardsByText: a linked title with the subject name', () => {
    const original = card('Moonrise Voyage', '71', 'series');
    const docu = card('Behind Moonrise Voyage', '72', 'movie');
    const unrelated = card('Pond Notes', '73', 'movie');
    const message = 'Etwas wie Moonrise Voyage, das ich noch nicht kenne';
    const text =
        'Als Klassiker [Moonrise Voyage](ref:71:series), dazu [Behind Moonrise Voyage](ref:72:movie).';

    it('keeps the card of an unseen title the answer links, though it shares the subject name', () => {
        const unseenIds = new Set(['uuid-71', 'uuid-72']);
        expect(
            filterCardsByText([unrelated, docu, original], text, message, [], { unseenIds }),
        ).toEqual([original, docu]);
    });

    it('still drops the subject when the user has seen it', () => {
        const unseenIds = new Set(['uuid-72']);
        expect(
            filterCardsByText([unrelated, docu, original], text, message, [], { unseenIds }),
        ).toEqual([docu]);
    });

    it('drops cards the text does not name once it names others', () => {
        const unseenIds = new Set(['uuid-71', 'uuid-72', 'uuid-73']);
        expect(
            filterCardsByText([unrelated, docu, original], text, message, [], { unseenIds }).map(
                (c) => c.title,
            ),
        ).toEqual(['Moonrise Voyage', 'Behind Moonrise Voyage']);
    });
});

describe('filterCardsByText: a series named again with another episode code', () => {
    function ep(series: string, ext: string, season: number, num: number, title: string) {
        return {
            ...card(`${series} S${season}E${num}: ${title}`, ext, 'series'),
            actionUrl: `/watch/ep-${ext}-${season}-${num}`,
            episode: {
                id: `ep-${ext}-${season}-${num}`,
                seriesTitle: series,
                seasonNumber: season,
                episodeNumber: num,
                title,
            },
        } as RecommendedMovie;
    }
    const keep = { unnamedEpisodes: 'drop' } as const;

    it('keeps a linked episode when the text later announces a later one of the same series', () => {
        const e3 = ep('Lantern Hall', '81', 6, 3, 'Frost');
        const text =
            'Neu: [Lantern Hall](ref:episode:ep-81-6-3), Staffel 6 Folge 3. Bald: Lantern Hall (S06E05, "Thaw").';
        expect(filterCardsByText([e3], text, '', [], keep)).toEqual([e3]);
    });

    it('accepts any of several codes listed after the series name', () => {
        const e3 = ep('Lantern Hall', '81', 6, 3, 'Frost');
        const e4 = ep('Lantern Hall', '81', 6, 4, 'Ice');
        const text = 'Lantern Hall S06E03 und S06E04 sind neu.';
        expect(filterCardsByText([e3, e4], text, '', [], keep)).toEqual([e3, e4]);
    });

    it('still drops an unlinked card whose code the text contradicts', () => {
        const e12 = ep('Lantern Hall', '81', 4, 12, 'Frost');
        expect(filterCardsByText([e12], 'Lantern Hall S04E10 läuft.', '', [], keep)).toEqual([]);
    });
});

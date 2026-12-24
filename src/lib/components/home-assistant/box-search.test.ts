// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { SearchResultItem } from '$lib/api/content';
import {
    QUICK_CACHE_TTL_MS,
    QUICK_PASSES_PER_MINUTE,
    QuickAnswerCache,
    QuickPassBudget,
    filterFromText,
    filterOfCategories,
    groupEpisodes,
    videosFirst,
    SEARCH_RESULT_LIMIT,
    isBroaderMatch,
    searchTypesFor,
    SEARCH_TIPS,
    libraryFirst,
    episodeLabel,
    parseSearchText,
    rankNumberedEpisodes,
    withEpisodeNumbers,
    hasTitleMatch,
    instantQuestions,
    looksLikeQuestion,
    canPlayResult,
    rowMatchedTitle,
    rowSubtitle,
    shouldAutoAsk,
} from './box-search';

function item(title: string, type: SearchResultItem['type'] = 'series'): SearchResultItem {
    return { id: title, type, ids: {}, title } as SearchResultItem;
}

describe('looksLikeQuestion', () => {
    it.each([
        'wann läuft die Tagesschau',
        'Wer spielt in Dexter mit',
        'what should we watch',
        'dexter?',
        'Gibt es neue Folgen',
    ])('%s is a question', (text) => {
        expect(looksLikeQuestion(text)).toBe(true);
    });

    it.each(['Dexter', 'Stromberg', 'Tears of Steel', 'Wolf of Wall Street'])(
        '%s is a title',
        (text) => {
            expect(looksLikeQuestion(text)).toBe(false);
        },
    );
});

describe('hasTitleMatch', () => {
    it('matches the exact title, case and spacing aside', () => {
        expect(hasTitleMatch('  dexter ', [item('Dexter')])).toBe(true);
    });

    it('matches a title being typed (one or two words)', () => {
        expect(hasTitleMatch('strom', [item('Stromberg')])).toBe(true);
    });

    it('matches the stored alternative title', () => {
        const row = { ...item('The Office'), matchedTitle: 'Das Büro' } as SearchResultItem;
        expect(hasTitleMatch('das büro', [row])).toBe(true);
    });

    it('does not match a title that only contains the words', () => {
        expect(hasTitleMatch('office', [item('The Office')])).toBe(false);
    });
});

describe('shouldAutoAsk', () => {
    it('never asks for very short text', () => {
        expect(shouldAutoAsk('wer', [])).toBe(false);
    });

    it('asks for three or more words even when a title matches', () => {
        expect(shouldAutoAsk('Tears of Steel', [item('Tears of Steel', 'movie')])).toBe(true);
    });

    it('asks for a question', () => {
        expect(shouldAutoAsk('wann Bundesliga', null)).toBe(true);
    });

    it('does not ask for a title the results show', () => {
        expect(shouldAutoAsk('Dexter', [item('Dexter')])).toBe(false);
    });

    it('asks when nothing in the library matches the title', () => {
        expect(shouldAutoAsk('Breaking Bad', [item('Bad Sisters')])).toBe(true);
    });

    it('waits for the results before deciding on a bare title', () => {
        expect(shouldAutoAsk('Dexter', null)).toBe(false);
    });
});

describe('instantQuestions', () => {
    it('offers series questions about the top series', () => {
        const questions = instantQuestions([item('Dexter')]);
        expect(questions).toHaveLength(3);
        expect(questions.every((q) => q.includes('Dexter'))).toBe(true);
    });

    it('skips results it has no questions for', () => {
        const questions = instantQuestions([item('Song', 'track'), item('Up', 'movie')]);
        expect(questions).toHaveLength(2);
        expect(questions[0]).toContain('Up');
    });

    it('asks about a channel', () => {
        expect(instantQuestions([item('ZDF', 'tvchannel')])).toHaveLength(1);
    });

    it('offers nothing without a fitting result', () => {
        expect(instantQuestions([item('Song', 'track')])).toEqual([]);
    });
});

describe('QuickAnswerCache', () => {
    it('returns an answer for the same text, normalised', () => {
        const cache = new QuickAnswerCache(() => 0);
        cache.set('Wann läuft  Dexter', { text: 'a', recommendedMovies: [] });
        expect(cache.get(' wann läuft dexter')?.text).toBe('a');
    });

    it('forgets an answer after the TTL', () => {
        let now = 0;
        const cache = new QuickAnswerCache(() => now);
        cache.set('x', { text: 'a', recommendedMovies: [] });
        now = QUICK_CACHE_TTL_MS + 1;
        expect(cache.get('x')).toBeUndefined();
    });

    it('keeps at most 30 answers, dropping the oldest', () => {
        const cache = new QuickAnswerCache(() => 0);
        for (let i = 0; i < 31; i++) cache.set(`q${i}`, { text: `${i}`, recommendedMovies: [] });
        expect(cache.get('q0')).toBeUndefined();
        expect(cache.get('q30')?.text).toBe('30');
    });
});

describe('QuickPassBudget', () => {
    it('allows a few passes a minute, then again once the minute has passed', () => {
        let now = 0;
        const budget = new QuickPassBudget(() => now);
        for (let i = 0; i < QUICK_PASSES_PER_MINUTE; i++) expect(budget.take()).toBe(true);
        expect(budget.take()).toBe(false);
        now = 60_000;
        expect(budget.take()).toBe(true);
    });
});

describe('filterFromText', () => {
    it.each([
        ['Quillon S2E4', 'episode'],
        ['Folge 3 von Quillon', 'episode'],
        ['welche Staffel 2', 'episode'],
        ['ein Film mit Ada Vale', 'movie'],
        ['das neue Album von Orb', 'music'],
        ['was läuft live', 'tv'],
    ])('%s → %s', (text, filter) => {
        expect(filterFromText(text, true)).toBe(filter);
    });

    it('asks for no filter for a plain title', () => {
        expect(filterFromText('Quillon Harbour', true)).toBeNull();
    });

    it('never picks TV without Live TV', () => {
        expect(filterFromText('was läuft live', false)).toBeNull();
    });

    it.each([
        'Live Free or Die Hard',
        'Live and Let Die',
        'The Movie Night',
        'Movie 43',
        'Album Leaf Stories',
        'Scenes from the Film Festival',
        'Folge',
        'Film',
    ])('does not let "%s" be taken for a filter', (title) => {
        expect(filterFromText(title, true)).toBeNull();
    });

    it('needs more words than the hint phrase, with the hint at the start or end', () => {
        expect(filterFromText('Ada Vale Film', true)).toBe('movie');
        expect(filterFromText('Film mit Ada Vale', true)).toBe('movie');
        expect(filterFromText('Quillon Folge 7', true)).toBe('episode');
        expect(filterFromText('Folge 7', true)).toBeNull();
        expect(filterFromText('Quillon im TV', true)).toBe('tv');
    });
});

describe('videosFirst', () => {
    const scored = (title: string, type: SearchResultItem['type'], score: number) =>
        ({ ...item(title, type), id: `${type}-${title}`, score }) as SearchResultItem;
    const titles = (items: SearchResultItem[]) => items.map((i) => i.title);

    it('shows the films of a franchise although its audiobooks score a hair higher', () => {
        // Four audiobooks to one film, as the server mixes them.
        const items = Array.from({ length: 40 }, (_, n) =>
            n % 5 === 4
                ? scored(`Quillon Film ${n}`, 'movie', 4.8)
                : scored(`Quillon Book ${n}`, 'audiobook', 4.8333),
        );
        const shown = groupEpisodes(videosFirst(items, 'quillon'), SEARCH_RESULT_LIMIT).items;
        expect(shown.slice(0, 8).every((i) => i.type === 'movie')).toBe(true);
        expect(shown.slice(8).every((i) => i.type === 'audiobook')).toBe(true);
        expect(shown).toHaveLength(SEARCH_RESULT_LIMIT);
        expect(videosFirst(items, 'quillon')).toHaveLength(items.length);
    });

    it('leaves a clearly weaker film where it is', () => {
        const items = [
            scored('Quillon Harbour', 'audiobook', 4.83),
            scored('Quillon Nights', 'audiobook', 4.83),
            scored('Dirty Quillon', 'movie', 4.5),
        ];
        expect(titles(videosFirst(items, 'quillon ha'))).toEqual(titles(items));
    });

    it('keeps a title typed in full on top, whatever its type', () => {
        const items = [
            scored('Quillon Harbour', 'audiobook', 4.85),
            scored('Quillon Harbour Lights', 'movie', 4.8),
        ];
        expect(titles(videosFirst(items, 'quillon harbour'))).toEqual(titles(items));
    });

    it('does not lift titles the library lacks', () => {
        const items = [
            scored('Quillon Nights', 'audiobook', 4.83),
            {
                ...scored('Quillon', 'movie', 4.8),
                title: 'Quillon II',
                availability: { isAvailable: false },
            },
        ] as SearchResultItem[];
        expect(titles(videosFirst(items, 'quillon'))).toEqual(titles(items));
    });

    it('returns an empty list for no results', () => {
        expect(videosFirst([], 'quillon')).toEqual([]);
    });
});

describe('groupEpisodes', () => {
    const episode = (series: string, n: number) =>
        ({
            ...item(`${series} ${n}`, 'episode'),
            context: { series: { id: series, title: series } },
        }) as SearchResultItem;

    it('keeps two episodes per series and counts the rest', () => {
        const items = [item('Quillon'), ...[1, 2, 3, 4].map((n) => episode('Quillon', n))];
        const grouped = groupEpisodes(items, 8);
        expect(grouped.items.map((i) => i.title)).toEqual(['Quillon', 'Quillon 1', 'Quillon 2']);
        expect(grouped.hiddenEpisodes).toBe(2);
    });

    it('lets other titles take the freed places, up to the limit', () => {
        const items = [
            ...[1, 2, 3].map((n) => episode('Quillon', n)),
            item('Harbour Lights', 'movie'),
        ];
        expect(groupEpisodes(items, 3).items.map((i) => i.title)).toEqual([
            'Quillon 1',
            'Quillon 2',
            'Harbour Lights',
        ]);
    });
});

describe('parseSearchText', () => {
    it('drops the episode hint and keeps the numbers', () => {
        expect(parseSearchText('Quillon Folge 7', 'episode')).toEqual({
            query: 'Quillon',
            season: undefined,
            episode: 7,
        });
        expect(parseSearchText('Quillon S2E4', 'episode')).toEqual({
            query: 'Quillon S2E4',
            season: 2,
            episode: 4,
        });
        expect(parseSearchText('quillon s2e4', 'episode').query).toBe('quillon S2E4');
        expect(parseSearchText('Quillon Staffel 2 Folge 3', 'episode').query).toBe('Quillon S2E3');
        expect(parseSearchText('Staffel 3 von Quillon', 'episode')).toMatchObject({
            query: 'Quillon',
            season: 3,
        });
    });

    it('drops movie and music hint words', () => {
        expect(parseSearchText('ein Film mit Ada Vale', 'movie').query).toBe('ein Ada Vale');
        expect(parseSearchText('Album von Orb', 'music').query).toBe('Orb');
    });

    it('keeps the full text when too little would be left', () => {
        expect(parseSearchText('Folge 7', 'episode').query).toBe('Folge 7');
    });

    it('leaves All alone', () => {
        expect(parseSearchText('Quillon Folge 7', 'all')).toEqual({ query: 'Quillon Folge 7' });
    });
});

describe('rankNumberedEpisodes', () => {
    const ep = (s: number, e: number) =>
        ({
            ...item(`E${s}x${e}`, 'episode'),
            context: { seasonNumber: s, episodeNumber: e },
        }) as SearchResultItem;

    it('puts the asked-for episode first', () => {
        const ranked = rankNumberedEpisodes([ep(1, 1), ep(1, 7), ep(2, 7)], {
            query: 'x',
            season: 2,
            episode: 7,
        });
        expect(ranked.map((i) => i.title)).toEqual(['E2x7', 'E1x1', 'E1x7']);
    });
});

describe('withEpisodeNumbers', () => {
    it('fills in missing numbers by id, so "Folge 8" can rank', () => {
        const rows = [item('Q 07', 'episode'), item('Q 08', 'episode')].map((row, i) => ({
            ...row,
            id: `e${i + 7}`,
        })) as SearchResultItem[];
        const filled = withEpisodeNumbers(rows, [
            { id: 'e7', seasonNumber: 2, episodeNumber: 7 },
            { id: 'e8', seasonNumber: 2, episodeNumber: 8 },
        ]);
        expect(filled.map(episodeLabel)).toEqual(['S2 E7', 'S2 E8']);
        const ranked = rankNumberedEpisodes(filled, { query: 'Q', episode: 8 });
        expect(ranked[0].title).toBe('Q 08');
    });
});

describe('canPlayResult', () => {
    it('plays a movie the library has, not one it lacks, and never a series', () => {
        const have = { ...item('A', 'movie'), availability: { isAvailable: true, hasFile: true } };
        const lack = {
            ...item('B', 'movie'),
            availability: { isAvailable: false, canRequest: true },
        };
        expect(canPlayResult(have as SearchResultItem)).toBe(true);
        expect(canPlayResult(lack as SearchResultItem)).toBe(false);
        expect(canPlayResult(item('C', 'series'))).toBe(false);
    });
});

describe('rowMatchedTitle', () => {
    it('names the matched title in brackets and keeps it out of the line below', () => {
        const film = {
            ...item('Die Glutbowle', 'movie'),
            matchedTitle: 'The Ember Bowl',
        } as SearchResultItem;
        expect(rowMatchedTitle(film)).toBe('The Ember Bowl');
        expect(rowSubtitle(film)).toBe('');
        expect(rowMatchedTitle({ ...film, matchedTitle: 'die glutbowle' })).toBe('');
        expect(rowMatchedTitle(item('Plain', 'movie'))).toBe('');
    });
});

describe('rowSubtitle', () => {
    it('reads the series title for an episode (its number is in the type line)', () => {
        const episode = {
            ...item('The Lighthouse Bet', 'episode'),
            context: {
                seasonNumber: 2,
                episodeNumber: 8,
                series: { id: 's', title: 'Long Harbour' },
            },
        } as SearchResultItem;
        expect(rowSubtitle(episode)).toBe('Long Harbour');
        expect(episodeLabel(episode)).toBe('S2 E8');
    });
});

describe('libraryFirst', () => {
    const lacking = (title: string): SearchResultItem =>
        ({ ...item(title, 'movie'), availability: { isAvailable: false } }) as SearchResultItem;
    const having = (title: string): SearchResultItem =>
        ({ ...item(title, 'movie'), availability: { isAvailable: true } }) as SearchResultItem;

    it('puts titles the library lacks after the others, each in search order', () => {
        const out = libraryFirst([lacking('A'), having('B'), item('C'), lacking('D'), having('E')]);
        expect(out.map((row) => row.title)).toEqual(['B', 'C', 'E', 'A', 'D']);
    });

    it('keeps the order when nothing is missing', () => {
        expect(libraryFirst([having('B'), item('C')]).map((row) => row.title)).toEqual(['B', 'C']);
    });
});

describe('categories', () => {
    it('names the search types of each category (series is public "series", music its three kinds)', () => {
        expect(searchTypesFor([])).toBeUndefined();
        expect(searchTypesFor(['movie', 'tv'])).toBe('movie,series');
        expect(searchTypesFor(['music'])).toBe('track,album,artist');
        expect(searchTypesFor(['audiobook', 'anfragen'])).toBe('audiobook,anfragen');
    });

    it('comes down to one filter only for a single category that has a rule', () => {
        expect(filterOfCategories([])).toBe('all');
        expect(filterOfCategories(['episode'])).toBe('episode');
        expect(filterOfCategories(['tv'])).toBe('series');
        expect(filterOfCategories(['livetv_program'])).toBe('tv');
        expect(filterOfCategories(['audiobook'])).toBe('all');
        expect(filterOfCategories(['episode', 'movie'])).toBe('all');
    });

    it('tells a description or keyword match from a title match', () => {
        const base = item('Quillon', 'movie');
        expect(isBroaderMatch(base)).toBe(false);
        expect(isBroaderMatch({ ...base, reason: { kind: 'overview' } } as SearchResultItem)).toBe(
            true,
        );
        expect(isBroaderMatch({ ...base, reason: { kind: 'keyword' } } as SearchResultItem)).toBe(
            true,
        );
        expect(isBroaderMatch({ ...base, reason: { kind: 'title' } } as SearchResultItem)).toBe(
            false,
        );
    });

    it('lists the tips the search operators understand', () => {
        expect(SEARCH_TIPS).toEqual([
            'S3E7',
            'year:2020-2024',
            'rating:>8',
            'genre:action',
            '-horror',
        ]);
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** The pure rules of the season/episode drill-in. Example titles are invented. */
import { describe, expect, it } from 'vitest';
import type { SearchResultItem } from '$lib/api/content';
import {
    commonPrefix,
    drillFilterText,
    drillKey,
    episodeAsResult,
    episodeMatches,
    episodeProgress,
    nextUpEpisodeId,
    nextUpEpisodeIndex,
    nextUpSeasonIndex,
    orderSeasons,
    parseDrillFilter,
    seasonMatches,
    topLevelKey,
    type DrillEpisode,
    type DrillKeyContext,
    type DrillSeason,
} from './box-drill';

const season = (number: number, episodeCount = 10, watchedCount = 0): DrillSeason => ({
    id: `s${number}`,
    number,
    title: number === 0 ? 'Specials' : `Season ${number}`,
    episodeCount,
    watchedCount,
    episodesHref: `/api/series/x/episodes?season=${number}`,
});

const episode = (number: number, extra: Partial<DrillEpisode> = {}): DrillEpisode => ({
    id: `e${number}`,
    number,
    seasonNumber: 2,
    title: `Harbour Lights ${number}`,
    durationMs: 45 * 60000,
    watched: false,
    playable: true,
    progress: 0,
    item: {
        id: `e${number}`,
        type: 'episode',
        ids: {},
        title: 'x',
        images: {},
    } as SearchResultItem,
    ...extra,
});

describe('episode progress and the episode that stands out', () => {
    const withProgress = (progress: Record<string, unknown> | undefined) =>
        ({
            id: 'e',
            type: 'episode',
            ids: {},
            title: 'x',
            images: {},
            progress,
        }) as SearchResultItem;

    it('counts only an episode that is started and not finished', () => {
        expect(episodeProgress(withProgress(undefined))).toBe(0);
        expect(episodeProgress(withProgress({ fraction: 0.4, finished: false }))).toBe(0.4);
        expect(episodeProgress(withProgress({ fraction: 1, finished: true }))).toBe(0);
        expect(episodeProgress(withProgress({ fraction: 0.005, finished: false }))).toBe(0);
        expect(
            episodeProgress(
                withProgress({
                    fraction: null,
                    positionMs: 600000,
                    durationMs: 2400000,
                    finished: false,
                }),
            ),
        ).toBe(0.25);
    });

    it('picks the first unwatched playable episode, none when all are watched', () => {
        const list = [episode(1, { watched: true }), episode(2, { playable: false }), episode(3)];
        expect(nextUpEpisodeId(list)).toBe('e3');
        expect(nextUpEpisodeId([episode(1, { watched: true })])).toBeNull();
        expect(nextUpEpisodeId([episode(1, { playable: false })])).toBe('e1');
    });
});

describe('season order and next up', () => {
    it('puts specials last', () => {
        expect(orderSeasons([season(0), season(2), season(1)]).map((s) => s.number)).toEqual([
            1, 2, 0,
        ]);
    });

    it('preselects the first season with unwatched episodes, else the first', () => {
        expect(nextUpSeasonIndex([season(1, 10, 10), season(2, 10, 7), season(3)])).toBe(1);
        expect(nextUpSeasonIndex([season(1, 10, 10), season(2, 10, 10)])).toBe(0);
        // A partly watched special never beats a regular season.
        expect(nextUpSeasonIndex([season(1, 10, 10), season(0, 3, 0)])).toBe(0);
    });

    it('preselects the first unwatched episode that can be played, else the first unwatched, else the first', () => {
        expect(nextUpEpisodeIndex([episode(1, { watched: true }), episode(2), episode(3)])).toBe(1);
        expect(
            nextUpEpisodeIndex([
                episode(1, { watched: true }),
                episode(2, { playable: false }),
                episode(3),
            ]),
        ).toBe(2);
        expect(
            nextUpEpisodeIndex([episode(1, { watched: true }), episode(2, { playable: false })]),
        ).toBe(1);
        expect(nextUpEpisodeIndex([episode(1, { watched: true })])).toBe(0);
    });
});

describe('the typed filter', () => {
    it('reads numbers, codes and text', () => {
        expect(parseDrillFilter('')).toEqual({});
        expect(parseDrillFilter('4')).toEqual({ season: 4, episode: 4 });
        expect(parseDrillFilter('S2E4')).toEqual({ season: 2, episode: 4 });
        expect(parseDrillFilter('s2')).toEqual({ season: 2, episode: undefined });
        expect(parseDrillFilter('e4')).toEqual({ season: undefined, episode: 4 });
        expect(parseDrillFilter(' Lights ')).toEqual({ text: 'lights' });
    });

    it('narrows seasons by number while typing, by code and by title', () => {
        const seasons = [season(1), season(2), season(10), season(0)];
        const shown = (text: string) =>
            seasons.filter((s) => seasonMatches(s, text)).map((s) => s.number);
        expect(shown('')).toEqual([1, 2, 10, 0]);
        expect(shown('1')).toEqual([1, 10]);
        expect(shown('2')).toEqual([2]);
        expect(shown('s2e4')).toEqual([2]);
        expect(shown('e4')).toEqual([1, 2, 10, 0]);
        expect(shown('special')).toEqual([0]);
    });

    it('narrows episodes by number, by code of this season and by title', () => {
        const episodes = [episode(1), episode(4), episode(14), episode(24)];
        const shown = (text: string) =>
            episodes.filter((e) => episodeMatches(e, text)).map((e) => e.number);
        expect(shown('')).toEqual([1, 4, 14, 24]);
        expect(shown('4')).toEqual([4]);
        expect(shown('1')).toEqual([1, 14]);
        expect(shown('s2e4')).toEqual([4]);
        expect(shown('e14')).toEqual([14]);
        // The code names another season: nothing here.
        expect(shown('s3e4')).toEqual([]);
        expect(shown('lights')).toEqual([1, 4, 14, 24]);
    });

    it('takes the spent text off the input', () => {
        expect(drillFilterText('andy 4', 'andy')).toBe('4');
        expect(drillFilterText('andy', 'andy')).toBe('');
        expect(drillFilterText('bob', 'andy')).toBe('');
        expect(commonPrefix('andy 4', 'andy 5')).toBe('andy ');
    });
});

const ctx = (key: string, extra: Partial<DrillKeyContext> = {}): DrillKeyContext => ({
    key,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    value: 'andy',
    selectionStart: 4,
    selectionEnd: 4,
    ...extra,
});

describe('Right Arrow on a series row (top level)', () => {
    it('drills in only with the caret at the end and nothing selected', () => {
        expect(topLevelKey(ctx('ArrowRight'), true)).toBe('enter-series');
        // Caret inside the text: it moves the caret.
        expect(
            topLevelKey(ctx('ArrowRight', { selectionStart: 2, selectionEnd: 2 }), true),
        ).toBeNull();
        // A selection: Right collapses it.
        expect(
            topLevelKey(ctx('ArrowRight', { selectionStart: 0, selectionEnd: 4 }), true),
        ).toBeNull();
        expect(
            topLevelKey(ctx('ArrowRight', { selectionStart: 2, selectionEnd: 4 }), true),
        ).toBeNull();
    });

    it('leaves the key to the input while composing, with modifiers, on several lines or without a series', () => {
        expect(topLevelKey(ctx('ArrowRight', { isComposing: true }), true)).toBeNull();
        expect(topLevelKey(ctx('ArrowRight', { shiftKey: true }), true)).toBeNull();
        expect(topLevelKey(ctx('ArrowRight', { ctrlKey: true }), true)).toBeNull();
        expect(topLevelKey(ctx('ArrowRight', { altKey: true }), true)).toBeNull();
        expect(
            topLevelKey(
                ctx('ArrowRight', { value: 'a\nb', selectionStart: 3, selectionEnd: 3 }),
                true,
            ),
        ).toBeNull();
        expect(topLevelKey(ctx('ArrowRight'), false)).toBeNull();
        expect(topLevelKey(ctx('ArrowLeft'), true)).toBeNull();
    });
});

describe('keys inside the drill', () => {
    it('Left goes back only at position 0 without a selection', () => {
        expect(drillKey(ctx('ArrowLeft', { selectionStart: 0, selectionEnd: 0 }))).toBe('back');
        expect(drillKey(ctx('ArrowLeft', { value: '', selectionStart: 0, selectionEnd: 0 }))).toBe(
            'back',
        );
        expect(drillKey(ctx('ArrowLeft'))).toBeNull();
        expect(drillKey(ctx('ArrowLeft', { selectionStart: 1, selectionEnd: 1 }))).toBeNull();
        // A selection starting at 0: Left collapses it first.
        expect(drillKey(ctx('ArrowLeft', { selectionStart: 0, selectionEnd: 2 }))).toBeNull();
        expect(
            drillKey(ctx('ArrowLeft', { selectionStart: 0, selectionEnd: 0, shiftKey: true })),
        ).toBeNull();
        expect(
            drillKey(ctx('ArrowLeft', { selectionStart: 0, selectionEnd: 0, isComposing: true })),
        ).toBeNull();
    });

    it('Right goes into the row only from the end of a one-line input', () => {
        expect(drillKey(ctx('ArrowRight'))).toBe('forward');
        expect(drillKey(ctx('ArrowRight', { selectionStart: 1, selectionEnd: 1 }))).toBeNull();
        expect(drillKey(ctx('ArrowRight', { selectionStart: 0, selectionEnd: 4 }))).toBeNull();
        expect(drillKey(ctx('ArrowRight', { isComposing: true }))).toBeNull();
        expect(
            drillKey(ctx('ArrowRight', { value: 'a\nb', selectionStart: 3, selectionEnd: 3 })),
        ).toBeNull();
    });

    it('Backspace goes back only on an empty input', () => {
        expect(drillKey(ctx('Backspace', { value: '', selectionStart: 0, selectionEnd: 0 }))).toBe(
            'back',
        );
        expect(drillKey(ctx('Backspace'))).toBeNull();
        expect(
            drillKey(
                ctx('Backspace', {
                    value: '',
                    selectionStart: 0,
                    selectionEnd: 0,
                    isComposing: true,
                }),
            ),
        ).toBeNull();
    });

    it('Up and Down move over the rows, but leave a multi-line draft to the caret', () => {
        expect(drillKey(ctx('ArrowDown'))).toBe('down');
        expect(drillKey(ctx('ArrowUp'))).toBe('up');
        expect(drillKey(ctx('ArrowDown', { value: 'a\nb' }))).toBeNull();
        expect(drillKey(ctx('ArrowDown', { isComposing: true }))).toBeNull();
        expect(drillKey(ctx('ArrowDown', { shiftKey: true }))).toBeNull();
    });

    it('Enter picks the row, Ctrl/Cmd+Enter plays it, Shift+Enter and composing are the input', () => {
        expect(drillKey(ctx('Enter'))).toBe('activate');
        expect(drillKey(ctx('Enter', { ctrlKey: true }))).toBe('play');
        expect(drillKey(ctx('Enter', { metaKey: true }))).toBe('play');
        expect(drillKey(ctx('Enter', { shiftKey: true }))).toBeNull();
        expect(drillKey(ctx('Enter', { isComposing: true }))).toBeNull();
    });

    it('ignores every other key', () => {
        expect(drillKey(ctx('a'))).toBeNull();
        expect(drillKey(ctx('Escape'))).toBeNull();
    });
});

describe('episodeAsResult', () => {
    it('keeps the episode and fills in the series and the season', () => {
        const series = {
            id: 'ser',
            catalogId: null,
            type: 'series',
            title: 'Harbour',
        } as SearchResultItem;
        const raw = {
            id: 'e1',
            type: 'episode',
            ids: {},
            title: 'Pilot',
            images: {},
        } as SearchResultItem;
        const item = episodeAsResult(raw, series, 2);
        expect(item.type).toBe('episode');
        expect(item.context?.series?.title).toBe('Harbour');
        expect(item.context?.seasonNumber).toBe(2);
    });
});

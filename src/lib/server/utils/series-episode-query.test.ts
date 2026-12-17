// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { foldedWords, splitSeriesEpisodeQuery } from './series-episode-query.js';

describe('splitSeriesEpisodeQuery', () => {
    it('cuts two words both ways', () => {
        expect(splitSeriesEpisodeQuery('lantern orbit')).toEqual([
            { series: 'lantern', episode: 'orbit' },
            { series: 'orbit', episode: 'lantern' },
        ]);
    });

    it('offers series words at the start and at the end, longest series first', () => {
        const splits = splitSeriesEpisodeQuery('Quiet Orbit Lantern');
        expect(splits).toEqual([
            { series: 'quiet orbit', episode: 'lantern' },
            { series: 'orbit lantern', episode: 'quiet' },
            { series: 'quiet', episode: 'orbit lantern' },
            { series: 'lantern', episode: 'quiet orbit' },
        ]);
    });

    it('folds case, accents and punctuation', () => {
        expect(splitSeriesEpisodeQuery('Éclat, Straße')).toEqual([
            { series: 'eclat', episode: 'strasse' },
            { series: 'strasse', episode: 'eclat' },
        ]);
    });

    it('has no cut for one word, an S2E2 text, a sentence or one-letter words only', () => {
        expect(splitSeriesEpisodeQuery('lantern')).toEqual([]);
        expect(splitSeriesEpisodeQuery('quiet orbit S1E2')).toEqual([]);
        expect(
            splitSeriesEpisodeQuery('a quiet film about a lighthouse keeper and his dog'),
        ).toEqual([]);
        expect(splitSeriesEpisodeQuery('a b')).toEqual([]);
    });

    it('stays within ten cuts', () => {
        expect(splitSeriesEpisodeQuery('aa bb cc dd ee ff').length).toBeLessThanOrEqual(10);
    });
});

describe('foldedWords', () => {
    it('reads a title the way the splitter does', () => {
        expect(foldedWords('The Office!')).toBe('the office');
    });
});

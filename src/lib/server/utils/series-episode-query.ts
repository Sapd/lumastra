// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A search text that is a series name plus an episode title ("quiet orbit
 * lantern", "lantern quiet orbit"): the ways to cut it into a series part and
 * an episode part. Pure; the database decides which cut is real
 * (`searchEpisodesBySeriesAndTitle`).
 *
 * @module server/utils/series-episode-query
 */

import { parseEpisodeQuery } from './suggestion-utils.js';

/** Longer texts are sentences, not "series + episode title". */
export const MAX_SERIES_EPISODE_WORDS = 6;

export interface SeriesEpisodeSplit {
    /** Words taken as the series name, folded and space-separated. */
    series: string;
    /** The remaining words, taken as (the start of) an episode title. */
    episode: string;
}

/** Lower case, no accents, letters and digits separated by single spaces. */
function foldWords(text: string): string[] {
    return text
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/ß/g, 'ss')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .split(' ')
        .filter((word) => word.length >= 2);
}

/** The words of a text as {@link splitSeriesEpisodeQuery} reads them, as one string. */
export function foldedWords(text: string): string {
    return foldWords(text).join(' ');
}

/**
 * Every cut of the query into series words at the start (or at the end) and
 * the remaining words as the episode title. Empty for a single word, a
 * "Name S2E2" pattern (it has its own lookup) and a long sentence.
 */
export function splitSeriesEpisodeQuery(query: string): SeriesEpisodeSplit[] {
    if (parseEpisodeQuery(query)) return [];
    const words = foldWords(query);
    if (words.length < 2 || words.length > MAX_SERIES_EPISODE_WORDS) return [];
    const seen = new Set<string>();
    const out: SeriesEpisodeSplit[] = [];
    const add = (series: string[], episode: string[]): void => {
        const key = `${series.join(' ')}|${episode.join(' ')}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ series: series.join(' '), episode: episode.join(' ') });
    };
    // Longest series name first: "quiet orbit lantern" is "Quiet Orbit" + "lantern" before "Quiet" + ...
    for (let k = words.length - 1; k >= 1; k--) {
        add(words.slice(0, k), words.slice(k));
        add(words.slice(words.length - k), words.slice(0, words.length - k));
    }
    return out;
}

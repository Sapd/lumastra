// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { extractTitleSegmentsFromFilename } from './episode-filename-titles.js';

describe('extractTitleSegmentsFromFilename', () => {
    it('removes an explicit release ordinal before the title', () => {
        expect(
            extractTitleSegmentsFromFilename(
                'Amber Lantern - S01E01 - 004 - The Clockmaker Calls.mkv',
            ),
        ).toEqual(['The Clockmaker Calls']);
    });
    it('parses a 2-segment dotted release name', () => {
        const result = extractTitleSegmentsFromFilename(
            'Harborfolk.Grosse.Pause.S01E05E06.Vorname.Ashley.-.Hilfe.Miss.Finster.ist.verknallt.German.DL.480p.DSNP.WEB-DL.AAC.2.0.H.264-4SF.mkv',
        );
        expect(result).toHaveLength(2);
        expect(result[0]).toBe('Vorname Ashley');
        expect(result[1]).toBe('Hilfe Miss Finster ist verknallt');
    });

    it('parses a 1-segment dash release name', () => {
        const result = extractTitleSegmentsFromFilename(
            'HarborfolksHafentage-S06E01E02-Wenn Laternen flackern.mkv',
        );
        expect(result).toHaveLength(1);
        expect(result[0]).toBe('Wenn Laternen flackern');
    });

    it('returns [] for a filename with no season/episode token', () => {
        const result = extractTitleSegmentsFromFilename('SomeMovie.mkv');
        expect(result).toEqual([]);
    });

    it('returns [] for an empty string', () => {
        expect(extractTitleSegmentsFromFilename('')).toEqual([]);
    });

    it('returns [] when there is no title after the SE token', () => {
        const result = extractTitleSegmentsFromFilename('Show.S01E01.German.DL.720p.mkv');
        expect(result).toEqual([]);
    });

    it('handles a dotted release with a single title segment (no separator)', () => {
        const result = extractTitleSegmentsFromFilename(
            'Show.S02E03.Der.Einbruch.German.DL.1080p.WEB-DL.mkv',
        );
        expect(result).toHaveLength(1);
        expect(result[0]).toBe('Der Einbruch');
    });

    it('handles a dash release with two ` - ` separated segments', () => {
        const result = extractTitleSegmentsFromFilename(
            'ShowName-S01E03E04-Title One - Title Two.mkv',
        );
        expect(result).toHaveLength(2);
        expect(result[0]).toBe('Title One');
        expect(result[1]).toBe('Title Two');
    });

    it('strips extension before parsing', () => {
        const result = extractTitleSegmentsFromFilename('Show-S01E01-Episode Title.mp4');
        expect(result).toHaveLength(1);
        expect(result[0]).toBe('Episode Title');
    });

    // Sonarr's default naming ends with its quality name as a ` - ` segment:
    // "{Series} - S01E03 - {Title} - {Quality Full}". That segment is not a title.
    it.each([
        [
            'Star Trek - The Next Generation - S01E03 - The Naked Now - Bluray-720p.mkv',
            ['The Naked Now'],
        ],
        [
            'Star Trek - Voyager - S06E04 - Tinker Tenor Doctor Spy - DVD.mkv',
            ['Tinker Tenor Doctor Spy'],
        ],
        ['Amber Lantern - S02E11 - The Copper Moon - WEBDL-1080p Proper.mkv', ['The Copper Moon']],
        [
            'Amber Lantern - S02E12 - The Glass Harbour - Bluray-1080p Remux.mkv',
            ['The Glass Harbour'],
        ],
        ['Amber Lantern - S01E01 - Pilot - SDTV.mkv', ['Pilot']],
        ['Amber Lantern - S01E01-02 - Lanterns Lit - Bluray-720p.mkv', ['Lanterns Lit']],
        [
            'Amber Lantern - S01E05E06 - First Light - Last Light - HDTV-720p.mkv',
            ['First Light', 'Last Light'],
        ],
    ])('drops a trailing Sonarr quality segment: %s', (name, expected) => {
        expect(extractTitleSegmentsFromFilename(name)).toEqual(expected);
    });

    it('returns [] when the only segment after the episode token is a quality name', () => {
        expect(
            extractTitleSegmentsFromFilename('Amber Lantern - S01E04 - WEBDL-1080p.mkv'),
        ).toEqual([]);
    });

    it('keeps a title word that is only quality-like inside a longer title', () => {
        expect(
            extractTitleSegmentsFromFilename(
                'Amber Lantern - S01E07 - The DVD Thief - Bluray-720p.mkv',
            ),
        ).toEqual(['The DVD Thief']);
    });
});

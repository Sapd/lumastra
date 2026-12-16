// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
    invalidWantedLanguages,
    originalLanguageUnresolved,
    normalizeWantedLanguages,
    resolveEffectiveAudio,
    resolveEffectiveSubtitles,
} from './wanted-languages.js';

describe('normalizeWantedLanguages', () => {
    it('folds ISO 639-2 codes and names to ISO 639-1, keeps order, drops duplicates', () => {
        expect(
            normalizeWantedLanguages(['ger', 'DE', 'English', 'fre', 'pt-BR'], {
                allowOriginal: false,
                max: 10,
            }),
        ).toEqual(['de', 'en', 'fr', 'pt-br']);
    });

    it('keeps the original token only for audio', () => {
        expect(
            normalizeWantedLanguages(['original', 'de'], { allowOriginal: true, max: 5 }),
        ).toEqual(['original', 'de']);
        expect(
            normalizeWantedLanguages(['original', 'de'], { allowOriginal: false, max: 5 }),
        ).toEqual(['de']);
    });

    it('drops entries that are not languages and caps the list', () => {
        expect(
            normalizeWantedLanguages(['und', 'x y', '', 'de', 'en', 'fr'], {
                allowOriginal: false,
                max: 2,
            }),
        ).toEqual(['de', 'en']);
    });
});

describe('only known languages are accepted', () => {
    it.each(['qq', 'xx', 'abc', 'zz', 'und', 'mul'])('rejects %s', (code) => {
        expect(invalidWantedLanguages([code], { allowOriginal: true })).toEqual([code]);
        expect(normalizeWantedLanguages([code], { allowOriginal: true, max: 5 })).toEqual([]);
    });

    it('accepts a regional tag of a known language and folds 639-2 spellings', () => {
        expect(
            normalizeWantedLanguages(['pt-BR', 'jpn', 'zho'], { allowOriginal: false, max: 5 }),
        ).toEqual(['pt-br', 'ja', 'zh']);
    });

    it('dedupes before applying the cap', () => {
        expect(
            normalizeWantedLanguages(['de', 'ger', 'deu', 'German', 'en'], {
                allowOriginal: false,
                max: 2,
            }),
        ).toEqual(['de', 'en']);
    });
});

describe('originalLanguageUnresolved', () => {
    it('is true only when original is wanted and the title language is unknown', () => {
        expect(originalLanguageUnresolved(null, null, ['original'])).toBe(true);
        expect(originalLanguageUnresolved(null, 'xx', ['original'])).toBe(true);
        expect(originalLanguageUnresolved(null, 'ja', ['original'])).toBe(false);
        expect(originalLanguageUnresolved(null, null, ['de'])).toBe(false);
    });

    it("looks at the title's wish instead of the default when it names audio", () => {
        expect(originalLanguageUnresolved({ audio: ['de'] }, null, ['original'])).toBe(false);
        expect(originalLanguageUnresolved({ audio: ['original'] }, null, ['de'])).toBe(true);
        expect(originalLanguageUnresolved({ audio: [] }, null, ['original'])).toBe(true);
    });
});

describe('invalidWantedLanguages', () => {
    it('names the entries that are not usable', () => {
        expect(invalidWantedLanguages(['de', 'zz zz', 'original'], { allowOriginal: false })).toEqual(
            ['zz zz', 'original'],
        );
        expect(invalidWantedLanguages(['de', 'original'], { allowOriginal: true })).toEqual([]);
    });
});

describe('resolveEffectiveAudio', () => {
    it('uses the server default when the title has no wish', () => {
        expect(resolveEffectiveAudio(null, 'ja', ['original'])).toEqual(['ja']);
        expect(resolveEffectiveAudio({ audio: [] }, 'ja', ['de'])).toEqual(['de']);
    });

    it("a title's own wish replaces the default", () => {
        expect(resolveEffectiveAudio({ audio: ['de'] }, 'ja', ['original'])).toEqual(['de']);
    });

    it('resolves original to the title language, in any code format, and dedupes', () => {
        expect(resolveEffectiveAudio({ audio: ['original', 'de'] }, 'ger', [])).toEqual(['de']);
        expect(resolveEffectiveAudio({ audio: ['original', 'de'] }, 'en', [])).toEqual(['en', 'de']);
    });

    it('drops original when the title language is unknown', () => {
        expect(resolveEffectiveAudio({ audio: ['original', 'de'] }, null, [])).toEqual(['de']);
        expect(resolveEffectiveAudio({ audio: ['original'] }, 'xx', [])).toEqual([]);
    });
});

describe('resolveEffectiveSubtitles', () => {
    it('wish replaces the default; empty wish falls back', () => {
        expect(resolveEffectiveSubtitles({ subtitles: ['fr'] }, ['de'])).toEqual(['fr']);
        expect(resolveEffectiveSubtitles({ subtitles: [] }, ['de'])).toEqual(['de']);
        expect(resolveEffectiveSubtitles(null, [])).toEqual([]);
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const radarr = vi.hoisted(() => ({ isConfigured: vi.fn(() => true), getOrThrow: vi.fn() }));
const sonarr = vi.hoisted(() => ({ isConfigured: vi.fn(() => true), getOrThrow: vi.fn() }));
vi.mock('$lib/server/config.js', () => ({
    config: { RADARRURL: 'http://radarr.test', SONARRURL: 'http://sonarr.test' },
}));
vi.mock('$lib/server/sonarr.js', () => ({ radarrClient: radarr, sonarrClient: sonarr }));

const {
    deriveProfileLanguages,
    getOfferedProfileLanguages,
    languageFromName,
    namesDualLanguage,
    resetArrProfileLanguageCache,
    suggestProfile,
} = await import('./arr-profile-language.service.js');

const langFormat = (id: number, value: number, over: Record<string, unknown> = {}) => ({
    id,
    name: `cf${id}`,
    specifications: [
        {
            implementation: 'LanguageSpecification',
            negate: false,
            required: false,
            fields: [
                { name: 'value', value },
                { name: 'exceptLanguage', value: false },
            ],
            ...over,
        },
    ],
});

describe('languageFromName', () => {
    it.each([
        ['German', 'de'],
        ['Original', 'original'],
        ['Any', 'any'],
        ['Flemish', 'nl'],
        ['Portuguese (Brazil)', 'pt-br'],
        ['Unknown', null],
        ['', null],
    ])('%s -> %s', (name, expected) => {
        expect(languageFromName(name)).toBe(expected);
    });
});

describe('deriveProfileLanguages', () => {
    it('reads a Radarr profile language, Original and Any', () => {
        const out = deriveProfileLanguages(
            [
                { id: 1, name: 'DE', language: { id: 4, name: 'German' }, formatItems: [] },
                { id: 2, name: 'Orig', language: { id: -2, name: 'Original' }, formatItems: [] },
                { id: 3, name: 'Any', language: { id: -1, name: 'Any' }, formatItems: [] },
                { id: 4, name: 'Old', formatItems: [] },
            ],
            [],
        );
        expect(out.map((p) => p.language)).toEqual(['de', 'original', 'any', 'any']);
    });

    it('reads a Sonarr v4 profile from a positively scored language format', () => {
        const out = deriveProfileLanguages(
            [{ id: 7, name: 'German', formatItems: [{ format: 100, name: 'cf100', score: 50 }] }],
            [langFormat(100, 4)],
        );
        expect(out[0].language).toBe('de');
    });

    it('ignores a negative score, a negated spec and an except-language spec', () => {
        const items = (format: number, score: number) => [{ format, name: 'x', score }];
        const out = deriveProfileLanguages(
            [
                { id: 1, name: 'neg score', formatItems: items(100, -10) },
                { id: 2, name: 'negated', formatItems: items(101, 100) },
                { id: 3, name: 'except', formatItems: items(102, 100) },
                { id: 4, name: 'zero', formatItems: items(100, 0) },
            ],
            [
                langFormat(100, 4),
                langFormat(101, 4, { negate: true }),
                {
                    id: 102,
                    specifications: [
                        {
                            implementation: 'LanguageSpecification',
                            negate: false,
                            fields: [
                                { name: 'value', value: 4 },
                                { name: 'exceptLanguage', value: true },
                            ],
                        },
                    ],
                },
            ],
        );
        expect(out.map((p) => p.language)).toEqual(['any', 'any', 'any', 'any']);
    });

    it('takes the highest scored language format and maps the Original id', () => {
        const out = deriveProfileLanguages(
            [
                {
                    id: 1,
                    name: 'mixed',
                    formatItems: [
                        { format: 100, score: 10 },
                        { format: 101, score: 80 },
                    ],
                },
                { id: 2, name: 'orig', formatItems: [{ format: 102, score: 5 }] },
            ],
            [langFormat(100, 4), langFormat(101, 1), langFormat(102, -2)],
        );
        expect(out.map((p) => p.language)).toEqual(['en', 'original']);
    });

    it('lets a Radarr custom format fill in when the profile language is Any', () => {
        const out = deriveProfileLanguages(
            [
                {
                    id: 1,
                    name: 'x',
                    language: { id: -1, name: 'Any' },
                    formatItems: [{ format: 100, score: 1 }],
                },
            ],
            [langFormat(100, 4)],
        );
        expect(out[0].language).toBe('de');
    });
});

describe('deriveProfileLanguages: sets and unknowns', () => {
    it('collects every language of a multi-language format and of every scored format', () => {
        const multi = {
            id: 200,
            specifications: [
                ...langFormat(200, 4).specifications,
                ...langFormat(200, 1).specifications,
            ],
        };
        const [p] = deriveProfileLanguages(
            [
                {
                    id: 1,
                    name: 'x',
                    formatItems: [
                        { format: 200, score: 5 },
                        { format: 100, score: 9 },
                    ],
                },
            ],
            [multi, langFormat(100, 2)],
        );
        expect(p.language).toBe('fr');
        expect(p.languages).toEqual(['fr', 'de', 'en']);
    });

    it('counts a format with a required non-language spec', () => {
        const format = langFormat(100, 4);
        format.specifications.push({
            implementation: 'ReleaseTitleSpecification',
            negate: false,
            required: true,
            fields: [{ name: 'value', value: 'x' }],
        } as never);
        const [p] = deriveProfileLanguages(
            [{ id: 1, name: 'x', formatItems: [{ format: 100, score: 1 }] }],
            [format],
        );
        expect(p.languages).toEqual(['de']);
    });

    it('reads an unmappable language as unknown, not any', () => {
        const out = deriveProfileLanguages(
            [
                { id: 1, name: 'u', language: { id: 0, name: 'Unknown' }, formatItems: [] },
                { id: 2, name: 'x', formatItems: [{ format: 100, score: 1 }] },
            ],
            [langFormat(100, 999)],
        );
        expect(out.map((p) => p.language)).toEqual([null, 'any']);
    });
});

describe('suggestProfile', () => {
    const p = (
        id: number,
        language: string | null,
        languages = language && language !== 'any' ? [language] : [],
    ) => ({
        id,
        language,
        languages,
    });
    const profiles = [p(1, 'en'), p(2, 'de'), p(3, 'any')];
    it('suggests the matching profile when the current one does not match', () => {
        expect(suggestProfile(profiles, 'de', 1, 1)).toEqual({
            suggestedProfileId: 2,
            noMatch: false,
        });
    });
    it('leaves a current profile that already matches', () => {
        expect(suggestProfile(profiles, 'de', 2, 1)).toEqual({
            suggestedProfileId: null,
            noMatch: false,
        });
    });
    it('matches on the whole language set of the current profile', () => {
        expect(
            suggestProfile([p(1, 'en', ['en', 'de']), p(2, 'de')], 'de', 1, 1).suggestedProfileId,
        ).toBeNull();
    });
    it('reports no match without suggesting', () => {
        expect(suggestProfile(profiles, 'fr', 1, 1)).toEqual({
            suggestedProfileId: null,
            noMatch: true,
        });
    });
    it('never preselects away from an any or unknown profile, or a missing one', () => {
        expect(suggestProfile(profiles, 'de', 3, 3)).toEqual({
            suggestedProfileId: null,
            noMatch: false,
        });
        expect(suggestProfile([p(1, null), p(2, 'de')], 'de', 1, 1).suggestedProfileId).toBeNull();
        expect(suggestProfile(profiles, 'de', 99, 1).suggestedProfileId).toBeNull();
    });
    it('says nothing when no profile has a real language', () => {
        expect(suggestProfile([p(1, 'any'), p(2, 'any')], 'de', 1, 1)).toEqual({
            suggestedProfileId: null,
            noMatch: false,
        });
    });
    it('prefers the default profile among several matches', () => {
        const many = [p(1, 'de'), p(2, 'de'), p(3, 'en')];
        expect(suggestProfile(many, 'de', 3, 2).suggestedProfileId).toBe(2);
        expect(suggestProfile(many, 'de', 3, 3).suggestedProfileId).toBe(1);
    });
    it('falls back to the base language (pt matches pt-br), exact first', () => {
        expect(suggestProfile([p(1, 'en'), p(2, 'pt-br')], 'pt', 1, 1).suggestedProfileId).toBe(2);
        expect(
            suggestProfile([p(1, 'en'), p(2, 'pt-br'), p(3, 'pt')], 'pt', 1, 1).suggestedProfileId,
        ).toBe(3);
        expect(
            suggestProfile([p(1, 'pt'), p(2, 'de')], 'pt-br', 1, 1).suggestedProfileId,
        ).toBeNull();
    });
    it('says nothing without a wish', () => {
        expect(suggestProfile(profiles, null, 1, 1)).toEqual({
            suggestedProfileId: null,
            noMatch: false,
        });
    });
});

describe('getOfferedProfileLanguages', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        resetArrProfileLanguageCache();
        radarr.isConfigured.mockReturnValue(true);
        sonarr.isConfigured.mockReturnValue(true);
        radarr.getOrThrow.mockReset();
        sonarr.getOrThrow.mockReset();
    });
    afterEach(() => vi.useRealTimers());

    const profileList = () => [
        { id: 1, name: 'HD', language: { id: 1, name: 'English' }, formatItems: [] },
        { id: 2, name: 'HD Deutsch', language: { id: 4, name: 'German' }, formatItems: [] },
    ];
    const both = [
        { id: 2, name: 'HD Deutsch' },
        { id: 1, name: 'hd' },
    ];
    const radarrAnswers = () =>
        radarr.getOrThrow.mockImplementation(async (path: string) =>
            path === '/api/v3/qualityprofile' ? profileList() : [],
        );

    it('annotates the identical profile set by id and name, and caches the answer', async () => {
        radarrAnswers();
        const first = await getOfferedProfileLanguages('radarr', both);
        expect(first && [...first].map(([id, v]) => [id, v.language])).toEqual([
            [2, 'de'],
            [1, 'en'],
        ]);
        await getOfferedProfileLanguages('radarr', both);
        expect(radarr.getOrThrow).toHaveBeenCalledTimes(2); // profiles + formats, once
    });

    it('shares one in-flight read between concurrent callers', async () => {
        radarrAnswers();
        await Promise.all([
            getOfferedProfileLanguages('radarr', both),
            getOfferedProfileLanguages('radarr', both),
        ]);
        expect(radarr.getOrThrow).toHaveBeenCalledTimes(2);
    });

    it('gives no annotation for another server (id, name or the full set differs)', async () => {
        radarrAnswers();
        expect(await getOfferedProfileLanguages('radarr', [{ id: 2, name: 'Other' }])).toBeNull();
        expect(await getOfferedProfileLanguages('radarr', [{ id: 9, name: 'HD' }])).toBeNull();
        // a subset of the *arr's profiles is not the same server either
        expect(await getOfferedProfileLanguages('radarr', [{ id: 1, name: 'HD' }])).toBeNull();
        expect(await getOfferedProfileLanguages('radarr', [])).toBeNull();
    });

    it('gives no annotation when the client is not configured or fails, and does not retry for 60 s', async () => {
        radarr.isConfigured.mockReturnValue(false);
        expect(await getOfferedProfileLanguages('radarr', both)).toBeNull();
        radarr.isConfigured.mockReturnValue(true);
        resetArrProfileLanguageCache();
        radarr.getOrThrow.mockRejectedValue(new Error('down'));
        expect(await getOfferedProfileLanguages('radarr', both)).toBeNull();
        const calls = radarr.getOrThrow.mock.calls.length;
        radarrAnswers();
        expect(await getOfferedProfileLanguages('radarr', both)).toBeNull();
        expect(radarr.getOrThrow.mock.calls.length).toBe(calls);
        await vi.advanceTimersByTimeAsync(61_000);
        expect(await getOfferedProfileLanguages('radarr', both)).not.toBeNull();
    });

    it('answers null after the 3 s deadline on a hanging *arr and reads again after recovery', async () => {
        radarr.getOrThrow.mockImplementation(() => new Promise(() => {}));
        const pending = getOfferedProfileLanguages('radarr', both);
        await vi.advanceTimersByTimeAsync(3_100);
        expect(await pending).toBeNull();
        radarrAnswers();
        await vi.advanceTimersByTimeAsync(61_000);
        expect(await getOfferedProfileLanguages('radarr', both)).not.toBeNull();
    });

    it('keeps the Radarr profile languages when the custom formats fail, but remembers it only 60 s', async () => {
        radarr.getOrThrow.mockImplementation(async (path: string) => {
            if (path === '/api/v3/customformat') throw new Error('boom');
            return profileList();
        });
        const out = await getOfferedProfileLanguages('radarr', both);
        expect(out?.get(2)?.language).toBe('de');
        const calls = radarr.getOrThrow.mock.calls.length;
        await getOfferedProfileLanguages('radarr', both);
        expect(radarr.getOrThrow.mock.calls.length).toBe(calls);
        await vi.advanceTimersByTimeAsync(61_000);
        await getOfferedProfileLanguages('radarr', both);
        expect(radarr.getOrThrow.mock.calls.length).toBeGreaterThan(calls);
    });

    it('reads Sonarr v4 profiles through custom formats, and gives up when they cannot be read', async () => {
        sonarr.getOrThrow.mockImplementation(async (path: string) =>
            path === '/api/v3/qualityprofile'
                ? [{ id: 5, name: 'DE', formatItems: [{ format: 100, score: 10 }] }]
                : [langFormat(100, 4)],
        );
        const ok = await getOfferedProfileLanguages('sonarr', [{ id: 5, name: 'DE' }]);
        expect(ok?.get(5)?.language).toBe('de');

        resetArrProfileLanguageCache();
        sonarr.getOrThrow.mockImplementation(async (path: string) => {
            if (path === '/api/v3/customformat') throw new Error('boom');
            return [{ id: 5, name: 'DE', formatItems: [] }];
        });
        expect(await getOfferedProfileLanguages('sonarr', [{ id: 5, name: 'DE' }])).toBeNull();
    });
});

describe('dual language (DL)', () => {
    it('reads DL from a name, never from WEB-DL', () => {
        for (const name of [
            'German DL',
            'German DL (undefined)',
            'DL',
            'HD-1080p German.DL',
            'Dual Audio',
            'MULTi',
            'Multi-Audio',
            'Multi-Language',
            'Dual-Language',
        ]) {
            expect(namesDualLanguage(name), name).toBe(true);
        }
        for (const name of [
            'WEB-DL',
            'WEBDL 1080p',
            'WEB.DL',
            'WEB DL',
            'HD Bluray + WEB',
            'Multiple',
            'German',
            'Handle',
            'Not German or English',
            'Multi-Episode',
            'Multi Season Pack',
            'Multi-Subs',
            'Multi Disc',
            'MULTi.SUBS',
            'No DL',
            'Not Dual',
            'Non-DL',
            'Dual Subs',
            'Dual Layer',
            'DLRip',
            'DL-Rip',
        ]) {
            expect(namesDualLanguage(name), name).toBe(false);
        }
    });

    it('marks a profile DL by its name, a scored DL format, or a format requiring two languages', () => {
        const required = (id: number) => ({
            id,
            name: `cf${id}`,
            specifications: [4, 1].map((value) => ({
                implementation: 'LanguageSpecification',
                negate: false,
                required: true,
                fields: [{ name: 'value', value }],
            })),
        });
        const out = deriveProfileLanguages(
            [
                { id: 1, name: 'German DL 1080p', language: { name: 'German' }, formatItems: [] },
                { id: 2, name: 'HD', formatItems: [{ format: 10, score: 100 }] },
                { id: 3, name: 'HD2', formatItems: [{ format: 11, score: 100 }] },
                {
                    id: 4,
                    name: 'HD3',
                    formatItems: [
                        { format: 10, score: -100 },
                        { format: 12, score: 50 },
                    ],
                },
                { id: 5, name: 'WEB-DL', language: { name: 'German' }, formatItems: [] },
            ],
            [{ id: 10, name: 'German DL', specifications: [] }, required(11), langFormat(12, 4)],
        );
        expect(out.map((p) => p.dualLanguage)).toEqual([true, true, true, false, false]);
        expect(out[2].languages).toEqual(['de', 'en']);
    });
});

describe('suggestProfile: DL always wins', () => {
    const p = (id: number, language: string | null, dualLanguage = false) => ({
        id,
        language,
        languages: language && language !== 'any' ? [language] : [],
        dualLanguage,
    });
    const en = p(1, 'en');
    const de = p(2, 'de');
    const deDl = p(3, 'de', true);

    it('takes German DL for an English or a German wish', () => {
        expect(suggestProfile([en, de, deDl], 'en', 1, 1, 'en').suggestedProfileId).toBe(3);
        expect(suggestProfile([en, de, deDl], 'de', 2, 1, 'en').suggestedProfileId).toBe(3);
        expect(suggestProfile([en, de, deDl], 'original', 1, 1, null).suggestedProfileId).toBe(3);
    });

    it('takes DL even when the original language is unknown or another one', () => {
        expect(suggestProfile([en, de, deDl], 'en', 1, 1, null).suggestedProfileId).toBe(3);
        expect(suggestProfile([en, de, deDl], 'en', 1, 1, 'ja').suggestedProfileId).toBe(3);
    });

    it('takes DL without a wish, whatever language the profile in place has', () => {
        expect(suggestProfile([en, de, deDl], null, 1, 1).suggestedProfileId).toBe(3);
        expect(suggestProfile([en, de, deDl], null, 2, 1).suggestedProfileId).toBe(3);
    });

    it('lets the wish decide when there is no DL profile', () => {
        expect(suggestProfile([en, de], 'en', 2, 2).suggestedProfileId).toBe(1);
        expect(suggestProfile([en, de], 'de', 1, 1).suggestedProfileId).toBe(2);
        expect(suggestProfile([en, de], null, 1, 1).suggestedProfileId).toBeNull();
    });

    it('picks the DL profile that covers the wish among several, then the default', () => {
        const frMulti = p(4, 'fr', true);
        expect(suggestProfile([en, deDl, frMulti], 'fr', 1, 3, 'en').suggestedProfileId).toBe(4);
        expect(suggestProfile([en, deDl, frMulti], 'de', 1, 4, 'en').suggestedProfileId).toBe(3);
        expect(suggestProfile([en, deDl, frMulti], 'en', 1, 4, 'en').suggestedProfileId).toBe(4);
        expect(suggestProfile([en, deDl, frMulti], null, 1, 4).suggestedProfileId).toBe(4);
    });

    it('keeps a DL profile in place unless it misses the wish and another DL covers it', () => {
        const frMulti = p(4, 'fr', true);
        expect(suggestProfile([en, deDl, frMulti], 'en', 3, 3, 'en').suggestedProfileId).toBeNull();
        expect(suggestProfile([en, deDl, frMulti], null, 3, 3).suggestedProfileId).toBeNull();
        expect(suggestProfile([en, deDl, frMulti], 'fr', 3, 3, 'en').suggestedProfileId).toBe(4);
        expect(suggestProfile([en, deDl], 'ja', 3, 3, 'en').suggestedProfileId).toBeNull();
    });

    it('moves from an any or unknown profile to DL, and never says "no match" with a DL profile', () => {
        expect(suggestProfile([p(1, 'any'), deDl], 'de', 1, 1).suggestedProfileId).toBe(3);
        expect(suggestProfile([p(1, null), deDl], null, 1, 1).suggestedProfileId).toBe(3);
        expect(suggestProfile([p(1, 'any'), de], 'de', 1, 1).suggestedProfileId).toBeNull();
        expect(suggestProfile([en, deDl], 'ja', 1, 1, 'en')).toEqual({
            suggestedProfileId: 3,
            noMatch: false,
        });
    });

    it('keeps a DL profile in place that covers the wish only through the original language', () => {
        const enDl = p(6, 'fr', true);
        enDl.languages = ['fr', 'en'];
        expect(suggestProfile([en, deDl, enDl], 'en', 3, 3, 'en').suggestedProfileId).toBeNull();
        expect(suggestProfile([en, deDl, enDl], 'en', 3, 3, 'ja').suggestedProfileId).toBe(6);
    });

    it('preselects DL when no profile is in place (no request profile, no server default)', () => {
        expect(suggestProfile([en, de, deDl], 'en', null, null).suggestedProfileId).toBe(3);
        expect(suggestProfile([en, de], 'en', null, null).suggestedProfileId).toBeNull();
    });

    it('counts a DL profile without a known language', () => {
        expect(suggestProfile([en, p(5, 'any', true)], 'en', 1, 1).suggestedProfileId).toBe(5);
    });
});

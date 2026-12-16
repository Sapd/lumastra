// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const overrides = vi.hoisted(
    () =>
        ({
            WANTED_AUDIO_LANGUAGES: ['de', 'original'],
            WANTED_SUBTITLE_LANGUAGES: ['de'],
            RADARR_EXTERNAL_URL: '',
            SONARR_EXTERNAL_URL: '',
        }) as Record<string, unknown>,
);
vi.mock('$lib/server/config.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('$lib/server/config.js')>();
    const config = new Proxy(actual.config, {
        get(target, prop, receiver) {
            if (typeof prop === 'string' && prop in overrides) return overrides[prop];
            return Reflect.get(target, prop, receiver);
        },
    });
    return { ...actual, config };
});

const mocks = vi.hoisted(() => ({
    groups: vi.fn(),
    wishes: vi.fn(),
    fetchList: vi.fn(),
    radarrConfigured: { on: true },
    sonarrConfigured: { on: true },
}));
vi.mock('$lib/server/database/connection.js', () => ({ getDb: () => ({}) }));
vi.mock('$lib/server/database/queries/library-language-report.queries.js', () => ({
    getLibraryLanguageGroups: mocks.groups,
}));
vi.mock('$lib/server/database/queries/arr-language-wishes.queries.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getLanguageWishes: mocks.wishes,
}));
vi.mock('$lib/server/services/arr-service-lists.js', () => ({ fetchArrList: mocks.fetchList }));
vi.mock('$lib/server/sonarr.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('$lib/server/sonarr.js')>()),
    radarrClient: { isConfigured: () => mocks.radarrConfigured.on },
    sonarrClient: { isConfigured: () => mocks.sonarrConfigured.on },
}));

const svc = await import('./arr-admin-language-report.service.js');
const { evaluateLanguageGaps } = svc;

import type { LibraryLanguageGroup } from '$lib/server/database/queries/library-language-report.queries.js';
import type { LanguageWish } from './arr-language-wish.service.js';

const group = (over: Partial<LibraryLanguageGroup>): LibraryLanguageGroup => ({
    titleId: 'm1',
    mediaType: 'movie',
    title: 'Example Film',
    year: 2001,
    tmdbId: 101,
    tvdbId: null,
    originalLanguage: 'ja',
    allProbed: true,
    anyAudioStream: true,
    anyUntaggedAudio: false,
    anyUntaggedSubtitles: false,
    audio: ['eng'],
    subtitles: [],
    units: 1,
    labels: [],
    ...over,
});
const wish = (over: Partial<LanguageWish>): LanguageWish => ({
    mediaType: 'movie',
    tmdbId: 101,
    requestId: null,
    requesterUserId: null,
    audio: [],
    subtitles: [],
    adminSet: false,
    updatedBy: null,
    createdAt: '',
    updatedAt: '',
    ...over,
});
const none = new Map<string, LanguageWish>();

describe('evaluateLanguageGaps', () => {
    it('lists every wanted audio language no file carries, and flags a missing first one', () => {
        const [t] = evaluateLanguageGaps([group({})], none);
        expect(t.row.audio?.wanted).toEqual(['de', 'ja']);
        expect(t.row.audio?.status).toBe('missing');
        expect(t.row.audio?.missing.map((m) => m.language)).toEqual(['de', 'ja']);
        expect(t.row.missingPreferred).toBe(true);
    });

    it('does not flag the preferred language when only a later one is missing', () => {
        const [t] = evaluateLanguageGaps([group({ audio: ['ger'] })], none);
        expect(t.row.audio?.missing.map((m) => m.language)).toEqual(['ja']);
        expect(t.row.missingPreferred).toBe(false);
    });

    it('reports ok for a covered title', () => {
        const [t] = evaluateLanguageGaps(
            [group({ audio: ['deu', 'jpn'], subtitles: ['ger'] })],
            none,
        );
        expect(t.row.audio?.status).toBe('ok');
        expect(t.row.subtitles?.status).toBe('ok');
    });

    it('counts the episodes that lack a language and names up to 5 of them', () => {
        const groups = [
            group({ mediaType: 'tv', units: 9, audio: ['ger', 'jpn'] }),
            group({
                mediaType: 'tv',
                units: 7,
                audio: ['jpn'],
                labels: ['S01E07', 'S01E01', 'S01E02', 'S01E03', 'S01E04'],
            }),
        ];
        const [t] = evaluateLanguageGaps(groups, none);
        expect(t.row.audio?.totalUnits).toBe(16);
        expect(t.row.audio?.missing).toEqual([
            { language: 'de', units: 7, episodes: ['S01E01', 'S01E02', 'S01E03', 'S01E04', 'S01E07'] },
        ]);
    });

    it('shows unprobed files as not checked, never as missing', () => {
        const [t] = evaluateLanguageGaps(
            [group({ allProbed: false, anyAudioStream: false, audio: [], subtitles: [] })],
            none,
        );
        expect(t.row.audio).toMatchObject({
            status: 'unchecked',
            missing: [],
            uncheckedUnits: 1,
            uncheckedReasons: ['unprobed'],
        });
        expect(t.row.subtitles?.status).toBe('unchecked');
    });

    it('a unit with one unprobed file is not missing even when the probed one lacks the language', () => {
        const [t] = evaluateLanguageGaps([group({ allProbed: false, audio: ['eng'] })], none);
        expect(t.row.audio?.status).toBe('unchecked');
    });

    it('an untagged track makes the unit not checked, not missing', () => {
        const [t] = evaluateLanguageGaps(
            [group({ anyUntaggedAudio: true, anyUntaggedSubtitles: true })],
            none,
        );
        expect(t.row.audio).toMatchObject({ status: 'unchecked', uncheckedReasons: ['untagged'] });
        expect(t.row.subtitles).toMatchObject({
            status: 'unchecked',
            uncheckedReasons: ['untagged'],
        });
    });

    it('a probed file without any audio stream is not checked; without subtitles it is missing', () => {
        const [t] = evaluateLanguageGaps([group({ anyAudioStream: false, audio: [] })], none);
        expect(t.row.audio).toMatchObject({
            status: 'unchecked',
            uncheckedReasons: ['no_audio_stream'],
        });
        expect(t.row.subtitles?.status).toBe('missing');
    });

    it('lets a sidecar subtitle of an unprobed file cover the language', () => {
        const [t] = evaluateLanguageGaps([group({ allProbed: false, subtitles: ['de'] })], none);
        expect(t.row.subtitles?.status).toBe('ok');
    });

    it("uses a title's own wish instead of the server default", () => {
        const wishes = new Map([['movie:101', wish({ audio: ['fr'], subtitles: ['en'] })]]);
        const [t] = evaluateLanguageGaps([group({ audio: ['fra'] })], wishes);
        expect(t.row.audio).toMatchObject({ wanted: ['fr'], fromWish: true, status: 'ok' });
        expect(t.row.subtitles).toMatchObject({ wanted: ['en'], fromWish: true });
    });

    it('a title without a TMDB id cannot carry a wish and uses the default', () => {
        const wishes = new Map([['movie:101', wish({ audio: ['fr'] })]]);
        const [t] = evaluateLanguageGaps([group({ tmdbId: null })], wishes);
        expect(t.row.audio?.fromWish).toBe(false);
    });

    it('flags an unknown original language and skips a title with nothing wanted', () => {
        const [t] = evaluateLanguageGaps([group({ originalLanguage: null })], none);
        expect(t.row.audio?.wanted).toEqual(['de']);
        expect(t.row.audio?.originalUnknown).toBe(true);
        const empty = evaluateLanguageGaps([group({})], none, {
            audio: () => [],
            subtitles: () => [],
        });
        expect(empty).toEqual([]);
    });

    it('keeps a title that wants only an unknown original, as unknown, not missing', () => {
        const wishes = new Map([['movie:101', wish({ audio: ['original'] })]]);
        const [t] = evaluateLanguageGaps([group({ originalLanguage: null })], wishes);
        expect(t.row.audio).toMatchObject({ wanted: [], originalUnknown: true, status: 'ok' });
    });

    it('accepts a regional tag for a wanted language without region, not the reverse', () => {
        const [a] = evaluateLanguageGaps([group({ audio: ['pt-br', 'jpn'] })], none, {
            audio: () => ['pt'],
            subtitles: () => [],
        });
        expect(a.row.audio?.status).toBe('ok');
        const [b] = evaluateLanguageGaps([group({ audio: ['pt'] })], none, {
            audio: () => ['pt-br'],
            subtitles: () => [],
        });
        expect(b.row.audio?.status).toBe('missing');
    });

    it('ignores unknown tags', () => {
        const [t] = evaluateLanguageGaps([group({ audio: ['und', 'mul'] })], none);
        expect(t.row.audio?.status).toBe('missing');
    });
});

describe('sortRows', () => {
    const item = (title: string, id: string, preferred: boolean) =>
        ({
            tvdbId: null,
            row: { title, titleId: id, missingPreferred: preferred },
        }) as unknown as import('./arr-admin-language-report.service.js').EvaluatedTitle;
    const items = [item('b', '2', false), item('a', '3', false), item('c', '1', true), item('a', '1', false)];

    it('puts preferred-missing first for audio and both, by title then id', () => {
        for (const kind of ['audio', 'both'] as const) {
            expect(svc.sortRows(items, kind).map((i) => i.row.title + i.row.titleId)).toEqual([
                'c1',
                'a1',
                'a3',
                'b2',
            ]);
        }
    });

    it('ignores the preferred flag for subtitles and unchecked', () => {
        for (const kind of ['subtitles', 'unchecked'] as const) {
            expect(svc.sortRows(items, kind).map((i) => i.row.title + i.row.titleId)).toEqual([
                'a1',
                'a3',
                'b2',
                'c1',
            ]);
        }
    });
});

const movieGroups = () => [
    group({ titleId: 'm1', title: 'Beta', tmdbId: 1, audio: ['eng'], originalLanguage: 'en' }),
    group({ titleId: 'm2', title: 'Alpha', tmdbId: 2, audio: ['ger'], originalLanguage: 'en', subtitles: [] }),
    group({
        titleId: 'm3',
        title: 'Gamma',
        tmdbId: 3,
        allProbed: false,
        audio: [],
        originalLanguage: 'en',
    }),
    group({
        titleId: 's1',
        mediaType: 'tv',
        title: 'Delta',
        tmdbId: 4,
        tvdbId: 40,
        audio: ['ger', 'eng'],
        subtitles: ['de'],
        originalLanguage: null,
        units: 3,
    }),
];

describe('loadLanguageReport', () => {
    beforeEach(() => {
        svc._resetLanguageReportCache();
        svc._resetLanguageLinkCache();
        mocks.groups.mockReset().mockResolvedValue(movieGroups());
        mocks.wishes.mockReset().mockResolvedValue(new Map());
        mocks.fetchList.mockReset();
        mocks.radarrConfigured.on = true;
        mocks.sonarrConfigured.on = true;
        overrides.RADARR_EXTERNAL_URL = '';
        overrides.SONARR_EXTERNAL_URL = '';
        overrides.WANTED_AUDIO_LANGUAGES = ['de', 'original'];
        overrides.WANTED_SUBTITLE_LANGUAGES = ['de'];
    });
    afterEach(() => vi.useRealTimers());

    const q = (over: Partial<Parameters<typeof svc.loadLanguageReport>[0]> = {}) => ({
        kind: 'both' as const,
        type: 'all' as const,
        offset: 0,
        limit: 50,
        ...over,
    });

    it('filters by kind and type, sorts and reports total', async () => {
        const all = await svc.loadLanguageReport(q());
        // Beta lacks the preferred language and comes first; Delta and Gamma have no gap.
        expect(all.rows.map((r) => r.title)).toEqual(['Beta', 'Alpha']);
        expect(all.total).toBe(2);
        const audio = await svc.loadLanguageReport(q({ kind: 'audio' }));
        expect(audio.rows.map((r) => r.title)).toEqual(['Beta', 'Alpha']);
        const subs = await svc.loadLanguageReport(q({ kind: 'subtitles', type: 'movie' }));
        expect(subs.rows.map((r) => r.title)).toEqual(['Alpha', 'Beta']);
        const tv = await svc.loadLanguageReport(q({ type: 'tv', kind: 'both' }));
        expect(tv.rows.map((r) => r.title)).toEqual([]);
    });

    it('lists unchecked titles and unresolved originals under kind=unchecked', async () => {
        const res = await svc.loadLanguageReport(q({ kind: 'unchecked' }));
        expect(res.rows.map((r) => r.title)).toEqual(['Delta', 'Gamma']);
    });

    it('slices by offset and limit while total stays the full size', async () => {
        const page = await svc.loadLanguageReport(q({ offset: 1, limit: 1 }));
        expect(page.rows.map((r) => r.title)).toEqual(['Alpha']);
        expect(page.total).toBe(2);
        expect(page.offset).toBe(1);
        expect(page.limit).toBe(1);
    });

    it('counts titles over the type-filtered set', async () => {
        const all = await svc.loadLanguageReport(q());
        expect(all).toMatchObject({
            titlesChecked: 4,
            titlesNotCheckedYet: 1,
            titlesOriginalUnknown: 1,
        });
        const movies = await svc.loadLanguageReport(q({ type: 'movie' }));
        expect(movies).toMatchObject({
            titlesChecked: 3,
            titlesNotCheckedYet: 1,
            titlesOriginalUnknown: 0,
        });
        const tv = await svc.loadLanguageReport(q({ type: 'tv' }));
        expect(tv).toMatchObject({
            titlesChecked: 1,
            titlesNotCheckedYet: 0,
            titlesOriginalUnknown: 1,
        });
    });

    it('serves paging from the cache for 60 s, shares one computation, refresh at most every 30 s', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
        await Promise.all([svc.loadLanguageReport(q()), svc.loadLanguageReport(q({ offset: 1 }))]);
        expect(mocks.groups).toHaveBeenCalledTimes(1);
        await svc.loadLanguageReport(q({ kind: 'audio' }));
        expect(mocks.groups).toHaveBeenCalledTimes(1);
        // The first forced run is honoured; a second one within 30 s is not.
        await svc.loadLanguageReport(q({ force: true }));
        expect(mocks.groups).toHaveBeenCalledTimes(2);
        await svc.loadLanguageReport(q({ force: true }));
        expect(mocks.groups).toHaveBeenCalledTimes(2);
        vi.setSystemTime(new Date('2026-12-16T10:00:31Z'));
        await svc.loadLanguageReport(q({ force: true }));
        expect(mocks.groups).toHaveBeenCalledTimes(3);
        vi.setSystemTime(new Date('2026-12-16T10:01:40Z'));
        await svc.loadLanguageReport(q());
        expect(mocks.groups).toHaveBeenCalledTimes(4);
    });

    it('recomputes when the wanted languages change', async () => {
        await svc.loadLanguageReport(q());
        overrides.WANTED_SUBTITLE_LANGUAGES = ['fr'];
        await svc.loadLanguageReport(q());
        expect(mocks.groups).toHaveBeenCalledTimes(2);
    });
});

describe('service links', () => {
    beforeEach(() => {
        svc._resetLanguageReportCache();
        svc._resetLanguageLinkCache();
        mocks.groups.mockReset().mockResolvedValue(movieGroups());
        mocks.wishes.mockReset().mockResolvedValue(new Map());
        mocks.fetchList.mockReset();
        mocks.radarrConfigured.on = true;
        mocks.sonarrConfigured.on = true;
        overrides.RADARR_EXTERNAL_URL = 'https://radarr.example.com/';
        overrides.SONARR_EXTERNAL_URL = 'https://sonarr.example.com';
    });
    afterEach(() => vi.useRealTimers());

    const rowsOf = async (type: 'movie' | 'tv' | 'all' = 'all') =>
        (await svc.loadLanguageReport({ kind: 'unchecked', type, offset: 0, limit: 50 })).rows;

    it('builds Radarr and Sonarr links from the cached lists', async () => {
        mocks.fetchList.mockImplementation(async (service: string) => ({
            ok: true,
            list:
                service === 'radarr'
                    ? [{ tmdbId: 3, titleSlug: '3' }]
                    : [{ tvdbId: 40, tmdbId: 4, titleSlug: 'delta-show' }],
        }));
        const rows = await rowsOf();
        expect(rows.find((r) => r.title === 'Gamma')?.serviceLink).toEqual({
            service: 'radarr',
            url: 'https://radarr.example.com/movie/3',
        });
        expect(rows.find((r) => r.title === 'Delta')?.serviceLink).toEqual({
            service: 'sonarr',
            url: 'https://sonarr.example.com/series/delta-show',
        });
        await rowsOf();
        expect(mocks.fetchList).toHaveBeenCalledTimes(2);
    });

    it('does not fetch anything when the External URL is unset or not http(s)', async () => {
        overrides.RADARR_EXTERNAL_URL = '';
        overrides.SONARR_EXTERNAL_URL = 'javascript:alert(1)';
        const rows = await rowsOf();
        expect(mocks.fetchList).not.toHaveBeenCalled();
        expect(rows.every((r) => r.serviceLink === null)).toBe(true);
    });

    it('does not fetch for a service that is not configured', async () => {
        mocks.radarrConfigured.on = false;
        mocks.fetchList.mockResolvedValue({ ok: true, list: [] });
        await rowsOf('movie');
        expect(mocks.fetchList).not.toHaveBeenCalled();
    });

    it('drops an unsafe slug', async () => {
        mocks.fetchList.mockResolvedValue({ ok: true, list: [{ tmdbId: 3, titleSlug: '..' }] });
        const rows = await rowsOf('movie');
        expect(rows.find((r) => r.title === 'Gamma')?.serviceLink).toBeNull();
    });

    it('still returns the rows when a list fails, and does not ask again for 60 s', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
        mocks.fetchList.mockResolvedValue({ ok: false, status: 'unreachable' });
        const rows = await rowsOf();
        expect(rows).toHaveLength(2);
        expect(rows.every((r) => r.serviceLink === null)).toBe(true);
        const calls = mocks.fetchList.mock.calls.length;
        await rowsOf();
        expect(mocks.fetchList).toHaveBeenCalledTimes(calls);
        vi.setSystemTime(new Date('2026-12-16T10:01:05Z'));
        svc._resetLanguageReportCache();
        await rowsOf();
        expect(mocks.fetchList.mock.calls.length).toBeGreaterThan(calls);
    });

    it('returns rows without links instead of waiting for a slow service', async () => {
        vi.useFakeTimers();
        mocks.fetchList.mockImplementation(() => new Promise(() => {}));
        const pending = svc.loadLanguageReport({ kind: 'unchecked', type: 'all', offset: 0, limit: 50 });
        await vi.advanceTimersByTimeAsync(svc.LANGUAGE_LINK_WAIT_MS + 1);
        const res = await pending;
        expect(res.rows).toHaveLength(2);
        expect(res.rows.every((r) => r.serviceLink === null)).toBe(true);
    });

    it('shares one in-flight list fetch per service between concurrent pages', async () => {
        mocks.fetchList.mockResolvedValue({ ok: true, list: [] });
        await Promise.all([rowsOf('movie'), rowsOf('movie')]);
        expect(mocks.fetchList.mock.calls.filter((c) => c[0] === 'radarr')).toHaveLength(1);
    });
});

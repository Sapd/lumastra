// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The language report against a real PostgreSQL: one statement over the whole
 * library, then the pure evaluation with real wishes.
 */

import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTestDb, closeTestDb } from '../../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../../tests/integration/helpers/cleanup.js';
import { getLibraryLanguageGroups } from './library-language-report.queries.js';
import { getLanguageWishes, upsertAdminLanguageWish } from './arr-language-wishes.queries.js';
import { evaluateLanguageGaps } from '../../services/arr-admin-language-report.service.js';
import {
    originalLanguageUnresolved,
    resolveEffectiveAudio,
    resolveEffectiveSubtitles,
} from '../../../shared/wanted-languages.js';

let sql: postgres.Sql;

const DEFAULT_AUDIO = ['de', 'original'];
const DEFAULT_SUBS = ['de'];
const resolvers = {
    audio: (wish: { audio: string[] } | null, original: string | null) =>
        resolveEffectiveAudio(wish, original, DEFAULT_AUDIO),
    originalUnknown: (wish: { audio: string[] } | null, original: string | null) =>
        originalLanguageUnresolved(wish, original, DEFAULT_AUDIO),
    subtitles: (wish: { subtitles: string[] } | null) =>
        resolveEffectiveSubtitles(wish, DEFAULT_SUBS),
};

beforeAll(() => {
    sql = getTestDb();
});
afterAll(async () => {
    await truncateTables(sql, ['arr_language_wishes']);
    await closeTestDb();
});
beforeEach(async () => {
    await truncateTables(sql, [...TEST_TABLES.media, 'arr_language_wishes']);
});

async function title(
    mediaType: 'movie' | 'tv',
    name: string,
    tmdb: number,
    opts: { original?: string; hasFiles?: boolean; status?: string } = {},
): Promise<string> {
    const id = randomUUID();
    await sql`INSERT INTO media_items(id,title,year,media_type,status,has_files)
              VALUES (${id},${name},2001,${mediaType},${opts.status ?? 'active'},${opts.hasFiles ?? mediaType === 'movie'})`;
    await sql`INSERT INTO external_ids(media_id,provider,external_id,media_type)
              VALUES (${id},'tmdb',${String(tmdb)},${mediaType})`;
    if (opts.original) {
        await sql`INSERT INTO provider_metadata(media_id,provider,metadata)
                  VALUES (${id},'tmdb',${sql.json({ original_language: opts.original })})`;
    }
    return id;
}

async function file(
    itemId: string,
    opts: {
        probed?: boolean;
        audio?: (string | null)[];
        commentary?: string[];
        forcedSubs?: string[];
        subs?: string[];
        sidecars?: string[];
        missing?: boolean;
    },
): Promise<string> {
    const id = randomUUID();
    await sql`INSERT INTO media_files(id,file_path,probed_at,is_missing)
              VALUES (${id},${`/fictional/${id}.mkv`},${opts.probed === false ? null : new Date()},${opts.missing ?? false})`;
    await sql`INSERT INTO media_file_items(file_id,media_item_id,is_default) VALUES (${id},${itemId},NOT EXISTS (SELECT 1 FROM media_file_items WHERE media_item_id=${itemId}))`;
    let index = 0;
    for (const lang of opts.audio ?? []) {
        await sql`INSERT INTO media_streams(file_id,stream_type,stream_index,codec,language) VALUES (${id},'audio',${index++},'aac',${lang})`;
    }
    for (const lang of opts.commentary ?? []) {
        await sql`INSERT INTO media_streams(file_id,stream_type,stream_index,codec,language,title) VALUES (${id},'audio',${index++},'aac',${lang},'Director commentary')`;
    }
    for (const lang of opts.forcedSubs ?? []) {
        await sql`INSERT INTO media_streams(file_id,stream_type,stream_index,codec,language,is_forced) VALUES (${id},'subtitle',${index++},'subrip',${lang},true)`;
    }
    for (const lang of opts.subs ?? []) {
        await sql`INSERT INTO media_streams(file_id,stream_type,stream_index,codec,language) VALUES (${id},'subtitle',${index++},'subrip',${lang})`;
    }
    for (const lang of opts.sidecars ?? []) {
        await sql`INSERT INTO external_subtitle_files(file_id,subtitle_path,language,format) VALUES (${id},${`/fictional/${id}.${lang}.srt`},${lang},'srt')`;
    }
    return id;
}

async function episode(
    seriesId: string,
    seasonId: string,
    number: number,
    opts: Parameters<typeof file>[1],
    season = 1,
): Promise<void> {
    const id = randomUUID();
    await sql`INSERT INTO media_items(id,title,media_type,status,has_files,parent_id,season_number,episode_number)
              VALUES (${id},${`Episode ${number}`},'episode','active',true,${seasonId},${season},${number})`;
    await file(id, opts);
}

async function series(name: string, tmdb: number, original = 'en'): Promise<{ id: string; season: string }> {
    const id = await title('tv', name, tmdb, { original, hasFiles: true });
    const season = randomUUID();
    await sql`INSERT INTO media_items(id,title,media_type,status,parent_id,season_number)
              VALUES (${season},'Season 1','season','active',${id},1)`;
    return { id, season };
}

async function report() {
    const groups = await getLibraryLanguageGroups(sql);
    const wishes = await getLanguageWishes(
        sql,
        groups.flatMap((g) => (g.tmdbId !== null ? [{ mediaType: g.mediaType, tmdbId: g.tmdbId }] : [])),
    );
    return new Map(evaluateLanguageGaps(groups, wishes, resolvers).map((e) => [e.row.title, e.row]));
}

describe('library language report (integration)', () => {
    it('a movie without a wanted audio track is missing it; a covered movie is ok', async () => {
        const bad = await title('movie', 'Only English', 1, { original: 'en' });
        await file(bad, { audio: ['eng'], subs: ['ger'] });
        const good = await title('movie', 'Has German', 2, { original: 'en' });
        await file(good, { audio: ['ger', 'eng'], sidecars: ['de'] });
        const rows = await report();
        expect(rows.get('Only English')?.audio?.status).toBe('missing');
        expect(rows.get('Only English')?.audio?.missing).toEqual([
            { language: 'de', units: null, episodes: [] },
        ]);
        expect(rows.get('Only English')?.missingPreferred).toBe(true);
        expect(rows.get('Has German')?.audio?.status).toBe('ok');
        expect(rows.get('Has German')?.subtitles?.status).toBe('ok');
    });

    it('resolves original to the title original language, over several files of one movie', async () => {
        const id = await title('movie', 'Foreign Film', 3, { original: 'ja' });
        await file(id, { audio: ['ger'] });
        await file(id, { audio: ['eng'] });
        const row = (await report()).get('Foreign Film')!;
        expect(row.audio?.wanted).toEqual(['de', 'ja']);
        expect(row.audio?.missing.map((m) => m.language)).toEqual(['ja']);
        expect(row.missingPreferred).toBe(false);
    });

    it('a series is missing a language when one episode lacks it, with counts', async () => {
        const s = await series('Example Show', 4);
        await episode(s.id, s.season, 1, { audio: ['ger'], sidecars: ['de'] });
        await episode(s.id, s.season, 2, { audio: ['ger'], subs: ['deu'] });
        await episode(s.id, s.season, 3, { audio: ['eng'], subs: ['eng'] });
        const row = (await report()).get('Example Show')!;
        expect(row.audio?.totalUnits).toBe(3);
        // The series' original language (en) is wanted too: two episodes lack it.
        expect(row.audio?.missing).toEqual([
            { language: 'de', units: 1, episodes: ['S01E03'] },
            { language: 'en', units: 2, episodes: ['S01E01', 'S01E02'] },
        ]);
        expect(row.subtitles?.missing).toEqual([
            { language: 'de', units: 1, episodes: ['S01E03'] },
        ]);
    });

    it('distinguishes an embedded subtitle from a sidecar and counts both as present', async () => {
        const a = await title('movie', 'Embedded Subs', 5, { original: 'de' });
        await file(a, { audio: ['ger'], subs: ['ger'] });
        const b = await title('movie', 'Sidecar Subs', 6, { original: 'de' });
        await file(b, { audio: ['ger'], sidecars: ['deu'] });
        const c = await title('movie', 'No Subs', 7, { original: 'de' });
        await file(c, { audio: ['ger'], subs: ['eng'], sidecars: ['fra'] });
        const rows = await report();
        expect(rows.get('Embedded Subs')?.subtitles?.status).toBe('ok');
        expect(rows.get('Sidecar Subs')?.subtitles?.status).toBe('ok');
        expect(rows.get('No Subs')?.subtitles?.status).toBe('missing');
    });

    it('an unprobed file is not checked, never missing; a sidecar still counts', async () => {
        const a = await title('movie', 'Unprobed', 8, { original: 'en' });
        await file(a, { probed: false });
        const b = await title('movie', 'Unprobed With Sidecar', 9, { original: 'en' });
        await file(b, { probed: false, sidecars: ['de'] });
        const rows = await report();
        expect(rows.get('Unprobed')?.audio?.status).toBe('unchecked');
        expect(rows.get('Unprobed')?.audio?.missing).toEqual([]);
        expect(rows.get('Unprobed')?.subtitles?.status).toBe('unchecked');
        expect(rows.get('Unprobed With Sidecar')?.subtitles?.status).toBe('ok');
        expect(rows.get('Unprobed With Sidecar')?.audio?.status).toBe('unchecked');
    });

    it("a title's own wish replaces the server default", async () => {
        const id = await title('movie', 'Wished', 10, { original: 'en' });
        await file(id, { audio: ['fra', 'eng'], subs: ['fra'] });
        await upsertAdminLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 10,
            audio: ['fr'],
            subtitles: ['en'],
            requestId: null,
            updatedBy: null as unknown as string,
        });
        const row = (await report()).get('Wished')!;
        expect(row.audio).toMatchObject({ wanted: ['fr'], fromWish: true, status: 'ok' });
        expect(row.subtitles).toMatchObject({ wanted: ['en'], fromWish: true, status: 'missing' });
    });

    it('leaves out missing files, inactive titles and titles without files', async () => {
        const a = await title('movie', 'Missing File', 11, { original: 'en' });
        await file(a, { audio: ['ger'], missing: true });
        const b = await title('movie', 'Deleted', 12, { status: 'deleted' });
        await file(b, { audio: ['eng'] });
        await title('movie', 'No Files', 13, { hasFiles: false });
        expect([...(await report()).keys()]).toEqual([]);
    });

    it('a unit with one unprobed file is not checked, even if the probed one lacks the language', async () => {
        const id = await title('movie', 'Two Versions', 20, { original: 'en' });
        await file(id, { audio: ['eng'] });
        await file(id, { probed: false });
        const row = (await report()).get('Two Versions')!;
        expect(row.audio).toMatchObject({ status: 'unchecked', uncheckedReasons: ['unprobed'] });
    });

    it('an untagged or und stream makes the unit not checked instead of missing', async () => {
        const a = await title('movie', 'Untagged', 21, { original: 'en' });
        await file(a, { audio: ['eng', null] });
        const b = await title('movie', 'Und Tag', 22, { original: 'en' });
        await file(b, { audio: ['eng', 'und'], subs: ['und'] });
        const rows = await report();
        expect(rows.get('Untagged')?.audio).toMatchObject({
            status: 'unchecked',
            uncheckedReasons: ['untagged'],
        });
        expect(rows.get('Und Tag')?.audio?.status).toBe('unchecked');
        expect(rows.get('Und Tag')?.subtitles?.status).toBe('unchecked');
    });

    it('a probed file without any audio stream is not checked', async () => {
        const id = await title('movie', 'Silent Probe', 23, { original: 'en' });
        await file(id, {});
        const row = (await report()).get('Silent Probe')!;
        expect(row.audio).toMatchObject({
            status: 'unchecked',
            uncheckedReasons: ['no_audio_stream'],
        });
        expect(row.subtitles?.status).toBe('missing');
    });

    it('forced-only subtitles and commentary audio do not count as the language', async () => {
        const id = await title('movie', 'Extras Only', 24, { original: 'de' });
        await file(id, { audio: ['eng'], commentary: ['ger'], forcedSubs: ['ger'] });
        const row = (await report()).get('Extras Only')!;
        expect(row.audio?.missing.map((m) => m.language)).toEqual(['de']);
        expect(row.subtitles?.status).toBe('missing');
    });

    it('counts files linked to the series row as a unit', async () => {
        const s = await series('Series Level', 25);
        await file(s.id, { audio: ['eng'] });
        const row = (await report()).get('Series Level')!;
        expect(row.audio?.totalUnits).toBe(1);
        expect(row.audio?.missing.map((m) => m.language)).toEqual(['de']);
    });

    it('leaves out specials (season 0, including a NULL episode season number under a season-0 row)', async () => {
        const s = await series('With Specials', 26);
        await episode(s.id, s.season, 1, { audio: ['ger', 'eng'], sidecars: ['de'] });
        const special = randomUUID();
        await sql`INSERT INTO media_items(id,title,media_type,status,parent_id,season_number)
                  VALUES (${special},'Specials','season','active',${s.id},0)`;
        await episode(s.id, special, 1, { audio: ['jpn'] }, 0);
        const nullNumbered = randomUUID();
        await sql`INSERT INTO media_items(id,title,media_type,status,has_files,parent_id,episode_number)
                  VALUES (${nullNumbered},'Extra','episode','active',true,${special},2)`;
        await file(nullNumbered, { audio: ['jpn'] });
        const row = (await report()).get('With Specials')!;
        expect(row.audio?.totalUnits).toBe(1);
        expect(row.audio?.status).toBe('ok');
    });

    it('a title without a TMDB id is judged against the default and cannot carry a wish', async () => {
        const id = randomUUID();
        await sql`INSERT INTO media_items(id,title,year,media_type,status,has_files)
                  VALUES (${id},'No Tmdb',2001,'movie','active',true)`;
        await file(id, { audio: ['eng'] });
        const row = (await report()).get('No Tmdb')!;
        expect(row.tmdbId).toBeNull();
        expect(row.audio).toMatchObject({ fromWish: false, wanted: ['de'] });
        expect(row.audio?.originalUnknown).toBe(true);
    });

    it('external ids cannot duplicate a title: the unique index rejects a second tmdb row', async () => {
        const id = await title('movie', 'Unique Ids', 27);
        await expect(
            sql`INSERT INTO external_ids(media_id,provider,external_id,media_type) VALUES (${id},'tmdb','28','movie')`,
        ).rejects.toThrow();
    });

    it('reads the whole library with one statement', async () => {
        for (let i = 0; i < 5; i++) {
            const id = await title('movie', `Film ${i}`, 100 + i, { original: 'en' });
            await file(id, { audio: ['eng'] });
        }
        let calls = 0;
        const counting = new Proxy(sql, {
            apply(target, thisArg, args) {
                calls++;
                return Reflect.apply(target as never, thisArg, args);
            },
        }) as unknown as postgres.Sql;
        const groups = await getLibraryLanguageGroups(counting);
        expect(groups).toHaveLength(5);
        expect(calls).toBe(1);
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import postgres from 'postgres';
import { getTestDatabaseUrl } from '../../../../tests/integration/setup/test-database.js';
import { truncateAllTestTables } from '../../../../tests/integration/helpers/cleanup.js';

// Mock ONLY the TMDB client so loadTmdbCatalog returns a fixed catalog (no
// network) - same pattern as episode-reconciliation.apply.integration.test.ts.
const mockCatalogHolder = {
    translatedTitles: [] as {
        id: number;
        name: string;
        seasonNumber: number;
        episodeNumber: number;
    }[],
    episodes: [] as {
        id: number;
        name: string;
        overview: string;
        seasonNumber: number;
        episodeNumber: number;
        stillPath: string | null;
    }[],
};

vi.mock('$lib/server/providers/implementations/tmdb/index.js', async (importActual) => {
    const actual =
        await importActual<typeof import('$lib/server/providers/implementations/tmdb/index.js')>();
    const mockClient = {
        isAvailable: () => true,
        getTVShowSeasons: async () => [
            {
                seasonNumber: 1,
                episodeCount: mockCatalogHolder.episodes.length,
            },
        ],
        getSeasonEpisodes: async () => mockCatalogHolder.episodes,
        getSeasonEpisodesInLanguage: async (_id: string, _season: number, language: string) =>
            language === 'de' ? mockCatalogHolder.translatedTitles : [],
    };
    return {
        ...actual,
        tmdbApi: mockClient,
        createTMDBApi: () => mockClient,
    };
});

const URL = getTestDatabaseUrl();

/**
 * A double pilot that the file numbering (Sonarr/TVDB) counts as two episodes
 * and the catalog (TMDB) counts as one. The library holds:
 *
 *   S01E01-02 - The Lighthouse Opens - Bluray-720p.mkv   (one long file)
 *   S01E03 - Salt in the Gears - Bluray-720p.mkv          (catalog E2)
 *   S01E04 - The Ferry Bell - Bluray-720p.mkv             (catalog E3)
 *   S01E05 - Night Tide - Bluray-720p.mkv                 (catalog E4)
 *
 * Positional binding hands the pilot's second half catalog E2, and every
 * later file the catalog episode before its own: the whole season shows the
 * next episode's title and description. (The shape of a real library's
 * season; the titles are invented.)
 */
describe('range file the catalog counts as one episode', () => {
    let sql: postgres.Sql;
    beforeAll(() => {
        sql = postgres(URL, { max: 2 });
    });
    beforeEach(async () => {
        await truncateAllTestTables(sql);
        mockCatalogHolder.translatedTitles = [];
        mockCatalogHolder.episodes = [
            ['The Lighthouse Opens', '/lighthouse.jpg'],
            ['Salt in the Gears', '/salt.jpg'],
            ['The Ferry Bell', null],
            ['Night Tide', null],
        ].map(([name, stillPath], index) => ({
            id: 990401 + index,
            name: name as string,
            overview: `About ${name}`,
            seasonNumber: 1,
            episodeNumber: index + 1,
            stillPath: stillPath as string | null,
        }));
    });
    afterAll(async () => {
        await sql.end();
    });

    async function fixture(
        files: { name: string; rows: { title: string; tmdb: string | null }[] }[],
    ): Promise<{ seriesId: string; episodeIds: string[]; fileIds: string[] }> {
        const [{ id: seriesId }] = await sql<
            { id: string }[]
        >`INSERT INTO media_items (title, media_type, status) VALUES ('Amber Lantern Couriers', 'tv', 'active') RETURNING id`;
        await sql`INSERT INTO external_ids (media_id, provider, external_id, media_type) VALUES (${seriesId}, 'tmdb', '990400', 'tv')`;
        const [{ id: seasonId }] = await sql<
            { id: string }[]
        >`INSERT INTO media_items (title, media_type, parent_id, season_number, status) VALUES ('Season 1', 'season', ${seriesId}, 1, 'active') RETURNING id`;
        const episodeIds: string[] = [];
        const fileIds: string[] = [];
        let number = 0;
        for (const file of files) {
            const [{ id: fileId }] = await sql<
                { id: string }[]
            >`INSERT INTO media_files (file_path, duration_seconds) VALUES (${`/test/${seriesId}/Amber Lantern - ${file.name}`}, ${2700 * file.rows.length}) RETURNING id`;
            fileIds.push(fileId);
            for (const [part, row] of file.rows.entries()) {
                number++;
                const [{ id: episodeId }] = await sql<
                    { id: string }[]
                >`INSERT INTO media_items (title, overview, media_type, parent_id, season_number, episode_number, status, title_binding)
                    VALUES (${row.title}, ${`About ${row.title}`}, 'episode', ${seasonId}, 1, ${number}, 'active', 'position') RETURNING id`;
                const split = file.rows.length > 1;
                await sql`INSERT INTO media_file_items (media_item_id, file_id, is_default, start_offset_ms, end_offset_ms, offset_source)
                    VALUES (${episodeId}, ${fileId}, true,
                        ${split ? part * 2_700_000 : null}, ${split ? (part + 1) * 2_700_000 : null},
                        ${split ? 'even-split' : null})`;
                if (row.tmdb)
                    await sql`INSERT INTO external_ids (media_id, provider, external_id, media_type) VALUES (${episodeId}, 'tmdb', ${row.tmdb}, 'episode')`;
                episodeIds.push(episodeId);
            }
        }
        return { seriesId, episodeIds, fileIds };
    }

    /** The shifted season as positional binding leaves it. */
    const shiftedSeason = [
        {
            name: 'S01E01-02 - The Lighthouse Opens - Bluray-720p.mkv',
            rows: [
                { title: 'The Lighthouse Opens', tmdb: '990401' },
                { title: 'Salt in the Gears', tmdb: '990402' },
            ],
        },
        {
            name: 'S01E03 - Salt in the Gears - Bluray-720p.mkv',
            rows: [{ title: 'The Ferry Bell', tmdb: '990403' }],
        },
        {
            name: 'S01E04 - The Ferry Bell - Bluray-720p.mkv',
            rows: [{ title: 'Night Tide', tmdb: '990404' }],
        },
        {
            name: 'S01E05 - Night Tide - Bluray-720p.mkv',
            rows: [{ title: 'Night Tide', tmdb: null }],
        },
    ];

    async function state(episodeIds: string[]) {
        const rows = await sql<
            {
                id: string;
                title: string;
                overview: string | null;
                tmdb: string | null;
                still: string | null;
            }[]
        >`SELECT mi.id, mi.title, mi.overview,
                (SELECT external_id FROM external_ids e WHERE e.media_id = mi.id AND e.provider = 'tmdb') AS tmdb,
                (SELECT metadata->>'still_path' FROM provider_metadata pm WHERE pm.media_id = mi.id AND pm.provider = 'tmdb') AS still
            FROM media_items mi WHERE mi.id = ANY(${episodeIds}::uuid[])`;
        return episodeIds.map((id) => {
            const r = rows.find((row) => row.id === id)!;
            return { title: r.title, overview: r.overview, tmdb: r.tmdb, still: r.still };
        });
    }

    /** Title, overview and identity; the backfill also fills missing stills. */
    async function identities(episodeIds: string[]) {
        return (await state(episodeIds)).map(({ still: _still, ...rest }) => rest);
    }

    it('binds every file to the episode its title names and marks the pilot half as part 2', async () => {
        const { backfillReconcileSeries } = await import('./episode-reconciliation.service.js');
        const { seriesId, episodeIds } = await fixture(shiftedSeason);
        const links = await sql`SELECT * FROM media_file_items ORDER BY media_item_id`;

        const result = await backfillReconcileSeries(sql, seriesId, { minConfidence: 0.9 });

        expect(result.appliedExternalIds).toBe(3);
        expect(result.quarantined).toBe(0);
        expect(await state(episodeIds)).toEqual([
            {
                title: 'The Lighthouse Opens',
                overview: 'About The Lighthouse Opens',
                tmdb: '990401',
                still: '/lighthouse.jpg',
            },
            {
                title: 'The Lighthouse Opens (2)',
                overview: 'About The Lighthouse Opens',
                tmdb: null,
                still: '/lighthouse.jpg',
            },
            {
                title: 'Salt in the Gears',
                overview: 'About Salt in the Gears',
                tmdb: '990402',
                still: '/salt.jpg',
            },
            {
                title: 'The Ferry Bell',
                overview: 'About The Ferry Bell',
                tmdb: '990403',
                still: null,
            },
            { title: 'Night Tide', overview: 'About Night Tide', tmdb: '990404', still: null },
        ]);
        // Identity only: no file link or segment window moves.
        expect(await sql`SELECT * FROM media_file_items ORDER BY media_item_id`).toEqual(links);
        const [move] =
            await sql`SELECT evidence, identity_released, prev_title FROM episode_reconciliation_moves WHERE episode_id = ${episodeIds[1]}`;
        expect(move).toEqual({
            evidence: 'range-continuation',
            identity_released: true,
            prev_title: 'Salt in the Gears',
        });
        // A second pass finds nothing left to do.
        const again = await backfillReconcileSeries(sql, seriesId, { minConfidence: 0.9 });
        expect(again.appliedExternalIds).toBe(0);
        expect(again.updatedTitles).toBe(0);
    });

    // The shift starts before the double episode, and the file title drops an
    // article ("Lighthouse Opens" for "The Lighthouse Opens"): the double file's
    // first row holds a later episode, not the one the file names.
    // The shift starts before the double episode, and the file title drops an
    // article ("Lighthouse Opens" for "The Lighthouse Opens"): the double file's
    // first row holds a later episode, not the one the file names.
    const shiftedBeforeRange = [
        {
            name: 'S01E01 - Lighthouse Opens - Bluray-720p.mkv',
            rows: [{ title: 'Salt in the Gears', tmdb: '990402' }],
        },
        {
            name: 'S01E02-03 - Salt in the Gears - Bluray-720p.mkv',
            rows: [
                { title: 'The Ferry Bell', tmdb: '990403' },
                { title: 'Night Tide', tmdb: '990404' },
            ],
        },
        {
            name: 'S01E04 - The Ferry Bell - Bluray-720p.mkv',
            rows: [{ title: 'The Ferry Bell', tmdb: null }],
        },
        {
            name: 'S01E05 - Night Tide - Bluray-720p.mkv',
            rows: [{ title: 'Night Tide', tmdb: null }],
        },
    ];

    it('rebinds a range file whose first row does not hold its episode yet', async () => {
        const { backfillReconcileSeries } = await import('./episode-reconciliation.service.js');
        const { seriesId, episodeIds } = await fixture(shiftedBeforeRange);

        await backfillReconcileSeries(sql, seriesId, { minConfidence: 0.9 });

        expect((await identities(episodeIds)).map(({ title, tmdb }) => ({ title, tmdb }))).toEqual([
            { title: 'The Lighthouse Opens', tmdb: '990401' },
            { title: 'Salt in the Gears', tmdb: '990402' },
            { title: 'Salt in the Gears (2)', tmdb: null },
            { title: 'The Ferry Bell', tmdb: '990403' },
            { title: 'Night Tide', tmdb: '990404' },
        ]);
    });

    it('undoes a newly bound range lead together with its continuation', async () => {
        const { backfillReconcileSeries } = await import('./episode-reconciliation.service.js');
        const { undoReconciliationMove } = await import('./episode-reconciliation-undo.service.js');
        const { seriesId, episodeIds } = await fixture(shiftedBeforeRange);
        const before = await identities(episodeIds);
        await backfillReconcileSeries(sql, seriesId, { minConfidence: 0.9 });
        const [move] =
            await sql`SELECT id FROM episode_reconciliation_moves WHERE episode_id = ${episodeIds[2]}`;
        await undoReconciliationMove(sql, move.id, 'range-continuation-test');
        expect(await identities(episodeIds)).toEqual(before);
    });

    it('never retitles a continuation whose lead stays where it is', async () => {
        const { backfillReconcileSeries } = await import('./episode-reconciliation.service.js');
        const { seriesId, episodeIds } = await fixture(shiftedBeforeRange);
        // The row holding the lead's episode is locked: the lead cannot take it.
        await sql`UPDATE media_items SET metadata_locked = true WHERE id = ${episodeIds[0]}`;

        await backfillReconcileSeries(sql, seriesId, { minConfidence: 0.9 });

        const after = await identities(episodeIds);
        expect(after[0]).toMatchObject({ title: 'Salt in the Gears', tmdb: '990402' });
        expect(after[2].title).not.toBe('Salt in the Gears (2)');
        const moves = await sql<{ evidence: string }[]>`
            SELECT evidence FROM episode_reconciliation_moves WHERE episode_id = ${episodeIds[2]}`;
        expect(moves.map((m) => m.evidence)).not.toContain('range-continuation');
    });

    it('undoes the whole shift as one group', async () => {
        const { backfillReconcileSeries } = await import('./episode-reconciliation.service.js');
        const { undoReconciliationMove } = await import('./episode-reconciliation-undo.service.js');
        const { seriesId, episodeIds } = await fixture(shiftedSeason);
        const before = await identities(episodeIds);
        await backfillReconcileSeries(sql, seriesId, { minConfidence: 0.9 });
        const [move] =
            await sql`SELECT id FROM episode_reconciliation_moves WHERE episode_id = ${episodeIds[1]}`;
        await undoReconciliationMove(sql, move.id, 'range-continuation-test');
        expect(await identities(episodeIds)).toEqual(before);
    });

    it('keeps the second half of a range file when no other file claims its episode', async () => {
        const { backfillReconcileSeries } = await import('./episode-reconciliation.service.js');
        mockCatalogHolder.episodes[1].name = 'The Lighthouse Opens, Part Two';
        const { seriesId, episodeIds } = await fixture([
            {
                name: 'S01E01-02 - The Lighthouse Opens - Bluray-720p.mkv',
                rows: [
                    { title: 'The Lighthouse Opens', tmdb: '990401' },
                    { title: 'The Lighthouse Opens, Part Two', tmdb: '990402' },
                ],
            },
            {
                name: 'S01E03 - The Ferry Bell - Bluray-720p.mkv',
                rows: [{ title: 'The Ferry Bell', tmdb: '990403' }],
            },
        ]);
        const before = await identities(episodeIds);
        const result = await backfillReconcileSeries(sql, seriesId, { minConfidence: 0.9 });
        expect(result.appliedExternalIds).toBe(0);
        expect(await identities(episodeIds)).toEqual(before);
    });

    it('keeps the second half when the range file title names no single catalog episode', async () => {
        const { backfillReconcileSeries } = await import('./episode-reconciliation.service.js');
        const season = structuredClone(shiftedSeason);
        season[0].name = 'S01E01-02 - Opening Night - Bluray-720p.mkv';
        const { seriesId, episodeIds } = await fixture(season);
        await backfillReconcileSeries(sql, seriesId, { minConfidence: 0.9 });
        const [, second] = await state(episodeIds);
        expect(second).toMatchObject({ title: 'Salt in the Gears', tmdb: '990402' });
    });

    it('keeps the second half when the file claiming its episode only matches fuzzily', async () => {
        const { backfillReconcileSeries } = await import('./episode-reconciliation.service.js');
        const season = structuredClone(shiftedSeason);
        season[1].name = 'S01E03 - Salt in the Gear - Bluray-720p.mkv';
        const { seriesId, episodeIds } = await fixture(season);
        await backfillReconcileSeries(sql, seriesId, { minConfidence: 0.9 });
        const [, second] = await state(episodeIds);
        expect(second).toMatchObject({ title: 'Salt in the Gears', tmdb: '990402' });
    });

    it('keeps a locked second half and the shift it blocks', async () => {
        const { backfillReconcileSeries } = await import('./episode-reconciliation.service.js');
        const { seriesId, episodeIds } = await fixture(shiftedSeason);
        await sql`UPDATE media_items SET metadata_locked = true WHERE id = ${episodeIds[1]}`;
        const before = await identities(episodeIds);
        await backfillReconcileSeries(sql, seriesId, { minConfidence: 0.9 });
        expect((await identities(episodeIds)).slice(0, 2)).toEqual(before.slice(0, 2));
    });
});

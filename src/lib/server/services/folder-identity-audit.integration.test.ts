// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Folder identity audit against a real database. The TMDB client is mocked at
 * the seam (`FolderIdentityAuditDeps`); every title is invented.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../tests/integration/helpers/cleanup.js';
import { MediaLifecycleService } from './media-lifecycle.service.js';
import {
    auditFolderIdentities,
    type FolderIdentityAuditDeps,
    type TmdbFindAnswer,
} from './folder-identity-audit.service.js';

const ROOT = '/media/lib';

describe('auditFolderIdentities (integration)', () => {
    let sql: postgres.Sql;

    const afterMatched = vi.fn(async () => undefined);

    beforeAll(() => {
        sql = getTestDb();
        vi.spyOn(MediaLifecycleService, 'afterMatched').mockImplementation(afterMatched);
    });
    afterAll(async () => {
        vi.restoreAllMocks();
        await closeTestDb();
    });
    beforeEach(async () => {
        afterMatched.mockClear();
        await truncateTables(sql, [...TEST_TABLES.media, 'library_paths', 'task_history']);
        const [group] = await sql<{ id: string }[]>`
            INSERT INTO library_groups (name) VALUES (${'Audit library ' + crypto.randomUUID()}) RETURNING id`;
        await sql`
            INSERT INTO library_paths (path, media_type, library_group_id)
            VALUES (${ROOT}, 'tv', ${group.id})`;
    });

    interface Seed {
        title: string;
        type: 'movie' | 'tv';
        folder: string;
        tmdb?: string | null;
        tmdbSource?: string;
        files?: boolean;
        extraIds?: { provider: string; id: string; source: string; type?: string }[];
    }

    /** A movie/series row, its external ids (backdated: months old, like prod's) and, with files, one file. */
    async function seed(s: Seed): Promise<{ id: string; file: string | null }> {
        const withFiles = s.files ?? true;
        const [item] = await sql<{ id: string }[]>`
            INSERT INTO media_items (title, media_type, has_files)
            VALUES (${s.title}, ${s.type}, ${withFiles}) RETURNING id`;
        const ids = [
            ...(s.tmdb
                ? [{ provider: 'tmdb', id: s.tmdb, source: s.tmdbSource ?? 'migration' }]
                : []),
            ...(s.extraIds ?? []),
        ];
        for (const e of ids) {
            await sql`
                INSERT INTO external_ids (media_id, provider, external_id, media_type, source, created_at)
                VALUES (${item.id}, ${e.provider}, ${e.id},
                        ${('type' in e && e.type) || (e.provider === 'tmdb' ? s.type : 'tv')},
                        ${e.source}, now() - interval '60 days')`;
        }
        if (!withFiles) return { id: item.id, file: null };
        let fileOwner = item.id;
        let file = `${ROOT}/${s.folder}/${s.title}.mkv`;
        if (s.type === 'tv') {
            const [season] = await sql<{ id: string }[]>`
                INSERT INTO media_items (title, media_type, parent_id, season_number, has_files)
                VALUES ('Season 1', 'season', ${item.id}, 1, true) RETURNING id`;
            const [ep] = await sql<{ id: string }[]>`
                INSERT INTO media_items (title, media_type, parent_id, season_number, episode_number, has_files)
                VALUES ('Episode 1', 'episode', ${season.id}, 1, 1, true) RETURNING id`;
            fileOwner = ep.id;
            file = `${ROOT}/${s.folder}/Season 01/${s.title} - S01E01.mkv`;
        }
        const [mf] = await sql<{ id: string }[]>`
            INSERT INTO media_files (file_path) VALUES (${file}) RETURNING id`;
        await sql`INSERT INTO media_file_items (file_id, media_item_id) VALUES (${mf.id}, ${fileOwner})`;
        return { id: item.id, file };
    }

    const idsOf = async (mediaId: string, provider: string) =>
        sql<{ external_id: string; source: string | null }[]>`
            SELECT external_id, source FROM external_ids
            WHERE media_id = ${mediaId} AND provider = ${provider} ORDER BY external_id`;

    function fakeTmdb(
        answers: Record<string, Partial<TmdbFindAnswer>>,
        opts: { failing?: string[]; missingIds?: string[] } = {},
    ) {
        const calls: string[] = [];
        const deps: FolderIdentityAuditDeps = {
            isAvailable: () => true,
            find: async (source, id) => {
                calls.push(`${source}:${id}`);
                if (opts.failing?.includes(`${source}:${id}`)) throw new Error('TMDB 429');
                const a = answers[`${source}:${id}`];
                return { movie_results: a?.movie_results ?? [], tv_results: a?.tv_results ?? [] };
            },
            tmdbIdExists: async (type, id) => {
                calls.push(`exists:${type}:${id}`);
                return !opts.missingIds?.includes(`${type}:${id}`);
            },
        };
        return { deps, calls };
    }

    it('replaces the wrong TMDB id with the one TMDB names for the folder imdb id, and drops the anime ids derived from the wrong one', async () => {
        const row = await seed({
            title: 'Harbor Lights',
            type: 'tv',
            folder: 'Harbor Lights (2016) [imdbid-tt1000001]',
            tmdb: '111',
            extraIds: [
                { provider: 'anilist', id: '9', source: 'fribb-anime-lists' },
                { provider: 'mal', id: '8', source: 'fribb-anime-lists' },
                { provider: 'jellyfin', id: 'abc', source: 'sync' },
            ],
        });
        const { deps, calls } = fakeTmdb({ 'imdb_id:tt1000001': { tv_results: [{ id: 222 }] } });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes.replaced).toBe(1);
        expect(await idsOf(row.id, 'tmdb')).toEqual([
            { external_id: '222', source: 'folder-id-audit' },
        ]);
        expect(await idsOf(row.id, 'anilist')).toEqual([]);
        expect(await idsOf(row.id, 'mal')).toEqual([]);
        expect((await idsOf(row.id, 'jellyfin')).length).toBe(1);
        expect(calls).toEqual(['imdb_id:tt1000001']);
        // The series re-fetches its metadata from the new id (series-sync).
        expect(afterMatched).toHaveBeenCalledWith(
            row.id,
            'tv',
            expect.objectContaining({ enqueueMetadataSync: true }),
        );
    });

    it('replaces a movie row the same way', async () => {
        const row = await seed({
            title: 'Quiet Monster',
            type: 'movie',
            folder: 'Quiet Monster (2018) [imdbid-tt2000002]',
            tmdb: '504056',
        });
        const { deps } = fakeTmdb({ 'imdb_id:tt2000002': { movie_results: [{ id: 507612 }] } });

        await auditFolderIdentities(sql, {}, deps);

        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['507612']);
    });

    it('merges the fileless twin that holds the correct id into the row with files, after removing the wrong id', async () => {
        const row = await seed({
            title: 'Crown of Rain',
            type: 'tv',
            folder: 'Crown of Rain (2024) [imdbid-tt3000003]',
            tmdb: '244463',
            extraIds: [{ provider: 'anilist', id: '5', source: 'fribb-anime-lists' }],
        });
        const twin = await seed({
            title: 'Crown of Rain',
            type: 'tv',
            folder: 'unused',
            tmdb: '215720',
            files: false,
        });
        const { deps } = fakeTmdb({ 'imdb_id:tt3000003': { tv_results: [{ id: 215720 }] } });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes.merged).toBe(1);
        expect(await sql`SELECT 1 FROM media_items WHERE id = ${twin.id}`).toHaveLength(0);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['215720']);
        expect(await idsOf(row.id, 'anilist')).toEqual([]);
        const [kept] = await sql<{ has_files: boolean }[]>`
            SELECT has_files FROM media_items WHERE id = ${row.id}`;
        expect(kept.has_files).toBe(true);
    });

    it('leaves a manually set TMDB id alone', async () => {
        const row = await seed({
            title: 'Paper Garden',
            type: 'tv',
            folder: 'Paper Garden (2017) [imdbid-tt4000004]',
            tmdb: '111',
            tmdbSource: 'manual',
        });
        const { deps } = fakeTmdb({ 'imdb_id:tt4000004': { tv_results: [{ id: 222 }] } });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes.manual).toBe(1);
        expect(await idsOf(row.id, 'tmdb')).toEqual([{ external_id: '111', source: 'manual' }]);
    });

    it('does nothing when /find has no answer (a title TMDB never linked to that imdb id)', async () => {
        const row = await seed({
            title: 'Orb Saga Z',
            type: 'tv',
            folder: 'Orb Saga Z (1989) [imdbid-tt5000005]',
            tmdb: '111',
        });
        const { deps } = fakeTmdb({});

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes['no-evidence']).toBe(1);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['111']);
    });

    it('does nothing when the only hit is another media type (a tv row against a movie result)', async () => {
        const row = await seed({
            title: 'Matrix Shorts',
            type: 'tv',
            folder: 'Matrix Shorts (2003) [imdbid-tt6000006]',
            tmdb: '111',
        });
        const { deps } = fakeTmdb({ 'imdb_id:tt6000006': { movie_results: [{ id: 333 }] } });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes['no-evidence']).toBe(1);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['111']);
    });

    it('does nothing when /find returns several results of the type', async () => {
        const row = await seed({
            title: 'Twin Peaks Lane',
            type: 'tv',
            folder: 'Twin Peaks Lane (2000) [imdbid-tt7000007]',
            tmdb: '111',
        });
        const { deps } = fakeTmdb({
            'imdb_id:tt7000007': { tv_results: [{ id: 1 }, { id: 2 }] },
        });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes.ambiguous).toBe(1);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['111']);
    });

    it('does nothing when the row already holds the answer', async () => {
        const row = await seed({
            title: 'Lantern Street',
            type: 'tv',
            folder: 'Lantern Street (2012) [imdbid-tt8000008]',
            tmdb: '222',
        });
        const { deps } = fakeTmdb({ 'imdb_id:tt8000008': { tv_results: [{ id: 222 }] } });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes.untouched).toBe(1);
        expect(await idsOf(row.id, 'tmdb')).toEqual([{ external_id: '222', source: 'migration' }]);
    });

    it('touches nothing and records an identity-conflict issue when the correct id belongs to another row WITH files', async () => {
        const wrong = await seed({
            title: 'Salt Roads',
            type: 'tv',
            folder: 'Salt Roads (2019) [imdbid-tt9000009]',
            tmdb: '111',
        });
        const other = await seed({
            title: 'Salt Roads',
            type: 'tv',
            folder: 'Salt Roads Other',
            tmdb: '222',
        });
        const { deps } = fakeTmdb({ 'imdb_id:tt9000009': { tv_results: [{ id: 222 }] } });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes['conflict-other-has-files']).toBe(1);
        expect((await idsOf(wrong.id, 'tmdb')).map((r) => r.external_id)).toEqual(['111']);
        expect((await idsOf(other.id, 'tmdb')).map((r) => r.external_id)).toEqual(['222']);
        const [file] = await sql<{ health_issues: { type: string }[] }[]>`
            SELECT health_issues FROM media_files WHERE file_path = ${wrong.file}`;
        expect(file.health_issues.map((i) => i.type)).toEqual(['series_identity_conflict']);
    });

    it('uses a tmdbid tag directly once TMDB has that id for the media type, without a /find', async () => {
        const row = await seed({
            title: 'Ember Court',
            type: 'movie',
            folder: 'Ember Court (2020) [tmdbid-424242]',
            tmdb: '111',
        });
        const { deps, calls } = fakeTmdb({});

        await auditFolderIdentities(sql, {}, deps);

        expect(calls).toEqual(['exists:movie:424242']);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['424242']);
    });

    it('asks TMDB for a tvdbid tag on a series', async () => {
        const row = await seed({
            title: 'Mossy Gate',
            type: 'tv',
            folder: 'Mossy Gate (2015) [tvdbid-777]',
            tmdb: '111',
        });
        const { deps, calls } = fakeTmdb({ 'tvdb_id:777': { tv_results: [{ id: 555 }] } });

        await auditFolderIdentities(sql, {}, deps);

        expect(calls).toEqual(['tvdb_id:777']);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['555']);
    });

    it('skips folders whose tags disagree with each other', async () => {
        const row = await seed({
            title: 'Split Tags',
            type: 'tv',
            folder: 'Split Tags (2016) [imdbid-tt1100011] [tmdbid-999]',
            tmdb: '111',
        });
        const { deps } = fakeTmdb({ 'imdb_id:tt1100011': { tv_results: [{ id: 222 }] } });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes.ambiguous).toBe(1);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['111']);
    });

    it('a dry run reports the repair and changes nothing', async () => {
        const row = await seed({
            title: 'Dry Dock',
            type: 'tv',
            folder: 'Dry Dock (2016) [imdbid-tt1200012]',
            tmdb: '111',
        });
        const { deps } = fakeTmdb({ 'imdb_id:tt1200012': { tv_results: [{ id: 222 }] } });

        const result = await auditFolderIdentities(sql, { dryRun: true }, deps);

        expect(result.outcomes['would-replace']).toBe(1);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['111']);
    });

    it('defers the twin merge while a library scan is running', async () => {
        const row = await seed({
            title: 'Late Tide',
            type: 'tv',
            folder: 'Late Tide (2016) [imdbid-tt1300013]',
            tmdb: '111',
        });
        const twin = await seed({
            title: 'Late Tide',
            type: 'tv',
            folder: 'unused',
            tmdb: '222',
            files: false,
        });
        await sql`
            INSERT INTO task_history (id, task_id, label, state, input, trigger, actor, processing_version)
            VALUES ('scan-1', 'file-library-scan', 'scan', 'active', '{}', '{}', '{}', '1')`;
        const { deps } = fakeTmdb({ 'imdb_id:tt1300013': { tv_results: [{ id: 222 }] } });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes.deferred).toBe(1);
        expect(await sql`SELECT 1 FROM media_items WHERE id = ${twin.id}`).toHaveLength(1);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['111']);
    });

    it('asks TMDB once per id, however many items carry it', async () => {
        await seed({
            title: 'Echo A',
            type: 'movie',
            folder: 'Echo (2001) [imdbid-tt1400014]',
            tmdb: '1',
        });
        await seed({
            title: 'Echo B',
            type: 'movie',
            folder: 'Echo (2001) [imdbid-tt1400014]',
            tmdb: '2',
        });
        const { deps, calls } = fakeTmdb({});

        await auditFolderIdentities(sql, {}, deps);

        expect(calls).toEqual(['imdb_id:tt1400014']);
    });

    it('ignores a tmdbid tag TMDB does not have for the row’s media type (a movie id in a series folder)', async () => {
        const row = await seed({
            title: 'Mistyped Tag',
            type: 'tv',
            folder: 'Mistyped Tag (2016) [tmdbid-8080]',
            tmdb: '111',
        });
        const { deps } = fakeTmdb({}, { missingIds: ['tv:8080'] });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes['no-evidence']).toBe(1);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['111']);
    });

    it('defers a row when one tag lookup fails, even though another tag answered', async () => {
        const row = await seed({
            title: 'Half Answer',
            type: 'tv',
            folder: 'Half Answer (2016) [imdbid-tt1500015] [tvdbid-4242]',
            tmdb: '111',
        });
        const { deps } = fakeTmdb(
            { 'imdb_id:tt1500015': { tv_results: [{ id: 222 }] } },
            { failing: ['tvdb_id:4242'] },
        );

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes.deferred).toBe(1);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['111']);
        // A failed lookup is not remembered as empty: the next run asks again and repairs.
        const healthy = fakeTmdb({
            'imdb_id:tt1500015': { tv_results: [{ id: 222 }] },
            'tvdb_id:4242': { tv_results: [{ id: 222 }] },
        });
        await auditFolderIdentities(sql, {}, healthy.deps);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['222']);
    });

    it('merges a dismissed fileless twin that holds the correct id', async () => {
        const row = await seed({
            title: 'Old Twin',
            type: 'tv',
            folder: 'Old Twin (2016) [imdbid-tt1600016]',
            tmdb: '111',
        });
        const twin = await seed({
            title: 'Old Twin',
            type: 'tv',
            folder: 'unused',
            tmdb: '222',
            files: false,
        });
        await sql`UPDATE media_items SET is_dismissed = true WHERE id = ${twin.id}`;
        const { deps } = fakeTmdb({ 'imdb_id:tt1600016': { tv_results: [{ id: 222 }] } });

        const result = await auditFolderIdentities(sql, {}, deps);

        expect(result.outcomes.merged).toBe(1);
        expect(await sql`SELECT 1 FROM media_items WHERE id = ${twin.id}`).toHaveLength(0);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['222']);
    });

    it('resumes: rows checked before the lookup budget ran out are not asked about again', async () => {
        for (const n of [1, 2, 3]) {
            await seed({
                title: `Resume ${n}`,
                type: 'movie',
                folder: `Resume ${n} (2001) [imdbid-tt170001${n}]`,
                tmdb: String(n),
            });
        }
        const answers = Object.fromEntries(
            [1, 2, 3].map((n) => [`imdb_id:tt170001${n}`, { movie_results: [{ id: n }] }]),
        );
        const first = fakeTmdb(answers);
        const r1 = await auditFolderIdentities(sql, { maxLookups: 2 }, first.deps);
        expect(r1.status).toBe('stopped');
        expect(r1.lookups).toBeLessThan(4);

        const second = fakeTmdb(answers);
        const r2 = await auditFolderIdentities(sql, {}, second.deps);
        expect(r2.status).toBe('completed');
        // Every id was asked exactly once across the two runs.
        expect([...first.calls, ...second.calls].sort()).toEqual(
            [1, 2, 3].map((n) => `imdb_id:tt170001${n}`).sort(),
        );
        expect(r2.outcomes['already-checked']).toBeGreaterThan(0);

        // A third run asks nothing: all three are marked.
        const third = fakeTmdb(answers);
        await auditFolderIdentities(sql, {}, third.deps);
        expect(third.calls).toEqual([]);
    });

    it('does not replace an id an operator set after the audit listed the row', async () => {
        const row = await seed({
            title: 'Race Row',
            type: 'tv',
            folder: 'Race Row (2016) [imdbid-tt1800018]',
            tmdb: '111',
        });
        const { deps } = fakeTmdb({ 'imdb_id:tt1800018': { tv_results: [{ id: 222 }] } });

        const result = await auditFolderIdentities(
            sql,
            {
                beforeWrite: async () => {
                    await sql`UPDATE external_ids SET source = 'manual' WHERE media_id = ${row.id} AND provider = 'tmdb'`;
                },
            },
            deps,
        );

        expect(result.outcomes.deferred).toBe(1);
        expect(await idsOf(row.id, 'tmdb')).toEqual([{ external_id: '111', source: 'manual' }]);
    });

    it('does not merge when the row’s id turned manual after the audit listed it', async () => {
        const row = await seed({
            title: 'Race Merge',
            type: 'tv',
            folder: 'Race Merge (2016) [imdbid-tt1900019]',
            tmdb: '111',
        });
        const twin = await seed({
            title: 'Race Merge',
            type: 'tv',
            folder: 'unused',
            tmdb: '222',
            files: false,
        });
        const { deps } = fakeTmdb({ 'imdb_id:tt1900019': { tv_results: [{ id: 222 }] } });

        const result = await auditFolderIdentities(
            sql,
            {
                beforeWrite: async () => {
                    await sql`UPDATE external_ids SET source = 'manual' WHERE media_id = ${row.id} AND provider = 'tmdb'`;
                },
            },
            deps,
        );

        expect(result.outcomes.deferred).toBe(1);
        expect(await sql`SELECT 1 FROM media_items WHERE id = ${twin.id}`).toHaveLength(1);
        expect((await idsOf(row.id, 'tmdb')).map((r) => r.external_id)).toEqual(['111']);
    });
});

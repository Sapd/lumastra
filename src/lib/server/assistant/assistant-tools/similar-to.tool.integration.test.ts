// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * similar_to against a real database with pgvector: the neighbours come from
 * the source's STORED vector (no embedding call), the library and age limits
 * hold, the source and its own seasons/episodes never come back, unwatched
 * titles lead, and a source without a vector still gets an answer.
 * Example titles are invented.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../../tests/integration/helpers/cleanup.js';
import {
    createTestMediaItem,
    insertTestMediaItem,
    createTestExternalIds,
    insertTestExternalIds,
    insertTestEmbedding,
    generateTestUserId,
    ensureTestUser,
} from '../../../../../tests/integration/fixtures/index.js';
import { placeInLibraryGroup } from '../../../../../tests/integration/fixtures/library-access.fixtures.js';
import { EMBEDDING_SOURCE } from '../../utils/embedding-source.js';
import { similarToTool } from './similar-to.tool.js';
import { assistantTestCtx, assistantTestUser } from './test-context.js';
import type { AssistantToolContext } from './types.js';

/** 1024-dim unit-ish vector: 1 on axis 0, `tilt` on axis 1. Smaller tilt = closer to SOURCE. */
const vec = (tilt: number, axis = 1): number[] =>
    Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : i === axis ? tilt : 0));

interface Seed {
    title: string;
    tmdbId: number;
    mediaType?: 'movie' | 'tv';
    embedding?: number[];
    group: string;
    age?: number;
    genres?: string[];
    keywords?: string[];
    rating?: number;
}

describe('similar_to (integration)', () => {
    let sql: postgres.Sql;
    const userId = generateTestUserId();
    let allowed: string;
    let denied: string;

    beforeAll(() => {
        sql = getTestDb();
    });
    afterAll(async () => {
        await closeTestDb();
    });
    beforeEach(async () => {
        await truncateTables(sql, [...TEST_TABLES.media, ...TEST_TABLES.userData]);
        await ensureTestUser(sql, userId);
        const mk = async (name: string): Promise<string> => {
            const [r] = await sql<{ id: string }[]>`
                INSERT INTO library_groups (name, sort_order, created_at, updated_at)
                VALUES (${name}, 1, NOW(), NOW()) RETURNING id`;
            return r.id;
        };
        allowed = await mk('Allowed');
        denied = await mk('Denied');
    });

    async function seed(s: Seed): Promise<{ id: string; leafIds: string[] }> {
        const mediaType = s.mediaType ?? 'movie';
        const item = createTestMediaItem({ media_type: mediaType, title: s.title });
        await insertTestMediaItem(sql, item);
        await insertTestExternalIds(
            sql,
            createTestExternalIds(item.id, { tmdbId: s.tmdbId, mediaType }),
        );
        if (s.embedding) {
            await insertTestEmbedding(sql, {
                media_id: item.id,
                embedding: s.embedding,
                source: EMBEDDING_SOURCE.LIBRARY,
            });
        }
        const placed = await placeInLibraryGroup(sql, {
            mediaItemId: item.id,
            mediaType,
            libraryGroupId: s.group === 'denied' ? denied : allowed,
        });
        if (s.age !== undefined) {
            await sql`UPDATE media_items SET age_rating = ${s.age} WHERE id = ${item.id}::uuid`;
        }
        await sql`
            INSERT INTO provider_metadata (media_id, provider, metadata, fetched_at)
            VALUES (${item.id}::uuid, 'tmdb', ${sql.json({
                overview: `${s.title} overview.`,
                genres: (s.genres ?? ['Drama']).map((name, i) => ({ id: 100 + i, name })),
                keywords: s.keywords ?? [],
                ...(s.rating !== undefined ? { vote_average: s.rating } : {}),
            })}, NOW())`;
        return { id: item.id, leafIds: placed.createdDescendantIds };
    }

    function ctx(over: Partial<AssistantToolContext> = {}): AssistantToolContext {
        const embedQuery = vi.fn(async () => {
            throw new Error('the embedding API must not be called');
        });
        return assistantTestCtx({
            sql,
            user: assistantTestUser({ userId }),
            userId,
            embedQuery,
            accessCtx: {
                username: 'alice',
                deniedGroupIds: [denied],
                ageRating: { maxAgeRating: 12, allowUnrated: true },
                liveTvAllowed: true,
                showUnavailableMedia: true,
            },
            ...over,
        });
    }

    const titles = (r: { summaryForModel: string }): string[] =>
        (JSON.parse(r.summaryForModel).results as { title: string }[]).map((x) => x.title);

    it('ranks by the stored vector, never calls the embedding API, and keeps the access boundary', async () => {
        await seed({
            title: 'Cobalt Lantern',
            tmdbId: 910001,
            group: 'allowed',
            embedding: vec(0),
        });
        await seed({
            title: 'Nearest Neighbour',
            tmdbId: 910002,
            group: 'allowed',
            embedding: vec(0.1),
        });
        await seed({
            title: 'Middling Match',
            tmdbId: 910003,
            group: 'allowed',
            embedding: vec(0.6),
        });
        await seed({
            title: 'Distant Cousin',
            tmdbId: 910004,
            group: 'allowed',
            embedding: vec(3),
        });
        // Same vector as the source, but invisible to this caller:
        await seed({ title: 'Denied Twin', tmdbId: 910005, group: 'denied', embedding: vec(0) });
        await seed({
            title: 'Adults Only Twin',
            tmdbId: 910006,
            group: 'allowed',
            age: 18,
            embedding: vec(0),
        });
        // No files: nothing to watch.
        const ghost = createTestMediaItem({ media_type: 'movie', title: 'Ghost Twin' });
        await insertTestMediaItem(sql, ghost);
        await insertTestExternalIds(
            sql,
            createTestExternalIds(ghost.id, { tmdbId: 910007, mediaType: 'movie' }),
        );
        await insertTestEmbedding(sql, {
            media_id: ghost.id,
            embedding: vec(0),
            source: EMBEDDING_SOURCE.LIBRARY,
        });
        // The same query text must not matter: this title is NOT the nearest by vector.
        const c = ctx();
        const result = await similarToTool.execute({ title: 'Cobalt Lantern' }, c);
        expect(c.embedQuery).not.toHaveBeenCalled();
        expect(titles(result)).toEqual(['Nearest Neighbour', 'Middling Match', 'Distant Cousin']);
        expect(JSON.parse(result.summaryForModel).similarTo).toBe('Cobalt Lantern');
    });

    it('excludes the source series and its own seasons and episodes', async () => {
        const src = await seed({
            title: 'Tidewater Chronicle',
            tmdbId: 920001,
            mediaType: 'tv',
            group: 'allowed',
            embedding: vec(0),
        });
        // Its episode carries an identical vector (worst case for the exclusion).
        for (const leaf of src.leafIds) {
            await insertTestEmbedding(sql, {
                media_id: leaf,
                embedding: vec(0),
                source: EMBEDDING_SOURCE.LIBRARY,
            });
        }
        await seed({
            title: 'Saltmarsh Days',
            tmdbId: 920002,
            mediaType: 'tv',
            group: 'allowed',
            embedding: vec(0.2),
        });
        const result = await similarToTool.execute({ title: 'Tidewater Chronicle' }, ctx());
        expect(titles(result)).toEqual(['Saltmarsh Days']);
    });

    it('lists unwatched titles first and marks the watched ones', async () => {
        await seed({
            title: 'Brass Meridian',
            tmdbId: 930001,
            group: 'allowed',
            embedding: vec(0),
        });
        const seen = await seed({
            title: 'Seen Already',
            tmdbId: 930002,
            group: 'allowed',
            embedding: vec(0.1),
        });
        await seed({ title: 'Fresh Pick', tmdbId: 930003, group: 'allowed', embedding: vec(0.5) });
        await sql`
            INSERT INTO user_media_state (user_id, media_id, is_watched)
            VALUES (${userId}::uuid, ${seen.id}::uuid, true)`;
        const result = await similarToTool.execute({ title: 'Brass Meridian' }, ctx());
        expect(titles(result)).toEqual(['Fresh Pick', 'Seen Already']);
        const d = JSON.parse(result.summaryForModel);
        expect(d.results[1].watched).toBe(true);
        expect(d.note).toContain('Unwatched titles are listed first');
    });

    it('a source without a stored vector falls back to the text embedding, then to genres and tags', async () => {
        await seed({
            title: 'Paper Lighthouse',
            tmdbId: 940001,
            group: 'allowed',
            genres: ['Comedy', 'Drama'],
            keywords: ['workplace', 'mockumentary', 'dvd'],
        });
        await seed({
            title: 'Open Plan Office',
            tmdbId: 940002,
            group: 'allowed',
            embedding: vec(0.3),
            genres: ['Comedy'],
            keywords: ['workplace', 'mockumentary'],
        });
        await seed({
            title: 'Gloomy Manor',
            tmdbId: 940003,
            group: 'allowed',
            embedding: vec(0.4),
            genres: ['Drama', 'Mystery'],
            keywords: ['murder'],
            rating: 9,
        });
        await seed({
            title: 'Cartoon Sunshine',
            tmdbId: 940004,
            group: 'allowed',
            genres: ['Animation', 'Family', 'Comedy'],
            keywords: ['workplace'],
        });
        await seed({
            title: 'Unrelated Western',
            tmdbId: 940005,
            group: 'allowed',
            genres: ['Western'],
        });

        // Embedding API up: the text vector is used.
        const up = ctx({ embedQuery: vi.fn(async () => `[${vec(0.3).join(',')}]`) });
        const viaText = await similarToTool.execute({ title: 'Paper Lighthouse' }, up);
        expect(up.embedQuery).toHaveBeenCalledOnce();
        expect(titles(viaText)[0]).toBe('Open Plan Office');
        expect(JSON.parse(viaText.summaryForModel).searchMode).toBeUndefined();

        // Embedding API down: genres + tags decide, not "best reviewed".
        const down = ctx({
            embedQuery: vi.fn(async () => {
                throw new Error('provider down');
            }),
        });
        const viaMeta = await similarToTool.execute({ title: 'Paper Lighthouse' }, down);
        const d = JSON.parse(viaMeta.summaryForModel);
        expect(d.searchMode).toBe('keyword');
        // The children's title shares a genre and a tag but is not about children: it ranks last.
        expect(titles(viaMeta)).toEqual(['Open Plan Office', 'Gloomy Manor', 'Cartoon Sunshine']);
        expect(titles(viaMeta)).not.toContain('Unrelated Western');
        expect(titles(viaMeta)).not.toContain('Paper Lighthouse');
        expect(d.keywordFallbackNote).toContain('themes');
    });

    it('uses the stored-vector path', async () => {
        await seed({ title: 'Timing Source', tmdbId: 950001, group: 'allowed', embedding: vec(0) });
        for (let i = 0; i < 30; i++) {
            await seed({
                title: `Filler ${i}`,
                tmdbId: 951000 + i,
                group: 'allowed',
                embedding: vec(0.1 + i / 10),
            });
        }
        const info = vi.fn();
        const c = ctx({ logger: { info, warn: vi.fn(), debug: vi.fn() } });
        const result = await similarToTool.execute({ title: 'Timing Source', n: 5 }, c);
        expect(titles(result)).toHaveLength(5);
        const call = info.mock.calls.find((x) => x[0] === 'similar_to executed');
        expect(call?.[1]).toMatchObject({ path: 'stored_vector', returned: 5 });
    });

    describe('started: true', () => {
        /** A series with `total` episodes; the first `watched` are finished, `resumeAt` (if any) is part-watched. */
        async function startedSeries(
            title: string,
            tmdbId: number,
            tilt: number,
            opts: { total: number; watched: number; partial?: boolean; group?: string },
        ): Promise<string> {
            const series = await seed({
                title,
                tmdbId,
                mediaType: 'tv',
                group: opts.group ?? 'allowed',
                embedding: vec(tilt),
            });
            const [seasonId, firstEpisode] = series.leafIds;
            const episodes = [firstEpisode];
            for (let n = 2; n <= opts.total; n++) {
                const [row] = await sql<{ id: string }[]>`
                    INSERT INTO media_items (parent_id, title, media_type, status, has_files, season_number, episode_number)
                    VALUES (${seasonId}::uuid, ${`${title} ep ${n}`}, 'episode', 'active', true,
                        (SELECT season_number FROM media_items WHERE id = ${seasonId}::uuid), ${n})
                    RETURNING id`;
                episodes.push(row.id);
            }
            for (let i = 0; i < opts.watched; i++) {
                await sql`
                    INSERT INTO user_media_state (user_id, media_id, is_watched)
                    VALUES (${userId}::uuid, ${episodes[i]}::uuid, true)`;
            }
            if (opts.partial) {
                await sql`
                    INSERT INTO user_media_state (user_id, media_id, is_watched, resume_position_ms)
                    VALUES (${userId}::uuid, ${episodes[opts.watched]}::uuid, false, 600000)`;
            }
            return series.id;
        }

        it('lists only started, unfinished, accessible titles, nearest first, with progress', async () => {
            await seed({
                title: 'Amber Source',
                tmdbId: 960001,
                mediaType: 'tv',
                group: 'allowed',
                embedding: vec(0),
            });
            await startedSeries('Far Started', 960002, 0.9, { total: 4, watched: 1 });
            await startedSeries('Near Started', 960003, 0.1, { total: 5, watched: 2 });
            await startedSeries('Mid Started', 960004, 0.4, {
                total: 3,
                watched: 0,
                partial: true,
            });
            await startedSeries('Finished Show', 960005, 0.05, { total: 2, watched: 2 });
            await startedSeries('Never Started', 960006, 0.06, { total: 3, watched: 0 });
            await startedSeries('Denied Started', 960007, 0.02, {
                total: 3,
                watched: 1,
                group: 'denied',
            });
            // A partly watched movie is a started title too; a finished one is not.
            const film = await seed({
                title: 'Half Film',
                tmdbId: 960008,
                group: 'allowed',
                embedding: vec(0.2),
            });
            await sql`UPDATE media_items SET runtime_seconds = 6000 WHERE id = ${film.id}::uuid`;
            await sql`
                INSERT INTO user_media_state (user_id, media_id, is_watched, resume_position_ms)
                VALUES (${userId}::uuid, ${film.id}::uuid, false, 1500000)`;
            const done = await seed({
                title: 'Done Film',
                tmdbId: 960009,
                group: 'allowed',
                embedding: vec(0.03),
            });
            await sql`
                INSERT INTO user_media_state (user_id, media_id, is_watched, resume_position_ms)
                VALUES (${userId}::uuid, ${done.id}::uuid, true, 900000)`;

            const c = ctx();
            const result = await similarToTool.execute({ title: 'Amber Source', started: true }, c);
            expect(c.embedQuery).not.toHaveBeenCalled();
            expect(titles(result)).toEqual([
                'Near Started',
                'Half Film',
                'Mid Started',
                'Far Started',
            ]);
            const d = JSON.parse(result.summaryForModel);
            expect(d.results[0].progress).toEqual({
                lastWatched: 'S1E2',
                episodesWatched: 2,
                episodesLeft: 3,
            });
            expect(d.results[1].progress).toEqual({ percentWatched: 25, resumeMinutes: 25 });
            expect(d.results[2].progress).toEqual({
                lastWatched: 'S1E1',
                episodesWatched: 0,
                episodesLeft: 3,
            });
        });

        it('says so when nothing similar was started', async () => {
            await seed({
                title: 'Lonely Source',
                tmdbId: 961001,
                group: 'allowed',
                embedding: vec(0),
            });
            await seed({
                title: 'Untouched',
                tmdbId: 961002,
                group: 'allowed',
                embedding: vec(0.1),
            });
            const result = await similarToTool.execute(
                { title: 'Lonely Source', started: true },
                ctx(),
            );
            expect(titles(result)).toEqual([]);
            expect(JSON.parse(result.summaryForModel).note).toContain('not started');
        });

        it('embeds the source text when it has no stored vector', async () => {
            await seed({
                title: 'Unembedded Source',
                tmdbId: 962001,
                mediaType: 'tv',
                group: 'allowed',
            });
            await startedSeries('Text Near', 962002, 0.1, { total: 3, watched: 1 });
            const embedQuery = vi.fn(async () => `[${vec(0).join(',')}]`);
            const result = await similarToTool.execute(
                { title: 'Unembedded Source', started: true },
                ctx({ embedQuery }),
            );
            expect(embedQuery).toHaveBeenCalledOnce();
            expect(titles(result)).toEqual(['Text Near']);
        });
    });
});

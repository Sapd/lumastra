// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Language wishes against real Postgres: the requester and admin writes (ownership
 * never moves, an admin-set wish is out of the requester's reach), the batched read, and the GDPR export and erasure of
 * the owner's wishes.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import postgres from 'postgres';
import {
    getTestDb,
    closeTestDb,
    getTestDatabaseUrl,
} from '../../../../../tests/integration/setup/test-database.js';
import { truncateTables } from '../../../../../tests/integration/helpers/cleanup.js';
import {
    generateTestUserId,
    ensureTestUser,
    derivedUsername,
} from '../../../../../tests/integration/fixtures/index.js';
import {
    deleteLanguageWish,
    deleteOwnLanguageWish,
    getLanguageWish,
    getLanguageWishes,
    removeLanguageWish,
    updateRequesterLanguageWish,
    upsertAdminLanguageWish,
    upsertRequesterLanguageWish,
    wishMapKey,
} from './arr-language-wishes.queries.js';
import { collectUserExport } from './gdpr-export.queries.js';
import { eraseUserData } from './gdpr-erasure.queries.js';

describe('arr_language_wishes queries', () => {
    let sql: postgres.Sql;
    let alice: ReturnType<typeof generateTestUserId>;
    let bob: ReturnType<typeof generateTestUserId>;
    let admin: ReturnType<typeof generateTestUserId>;

    beforeAll(async () => {
        sql = getTestDb();
    });
    afterAll(async () => {
        await closeTestDb();
    });
    beforeEach(async () => {
        await truncateTables(sql, ['arr_language_wishes', 'users']);
        alice = generateTestUserId();
        bob = generateTestUserId();
        admin = generateTestUserId();
        for (const id of [alice, bob, admin]) await ensureTestUser(sql, id);
    });

    const movie = { mediaType: 'movie', tmdbId: 603 } as const;
    const base = { ...movie, audio: ['de'], subtitles: ['en'] };

    it('stores and reads a requester wish with its language lists', async () => {
        const saved = await upsertRequesterLanguageWish(sql, {
            ...base,
            subtitles: ['en', 'fr'],
            requestId: 11,
            userId: alice,
        });
        expect(saved).toMatchObject({
            mediaType: 'movie',
            tmdbId: 603,
            requestId: 11,
            requesterUserId: alice,
            audio: ['de'],
            subtitles: ['en', 'fr'],
            adminSet: false,
            updatedBy: alice,
        });
        expect(await getLanguageWish(sql, movie)).toEqual(saved);
    });

    it('the owner may change their wish again, but never move it to another user', async () => {
        await upsertRequesterLanguageWish(sql, { ...base, requestId: 1, userId: alice });
        const again = await upsertRequesterLanguageWish(sql, {
            ...base,
            audio: ['original'],
            requestId: 2,
            userId: alice,
        });
        expect(again).toMatchObject({ audio: ['original'], requestId: 2, requesterUserId: alice });
        // Another requester is refused in the same statement; nothing changes.
        const refused = await upsertRequesterLanguageWish(sql, {
            ...base,
            audio: ['fr'],
            requestId: 3,
            userId: bob,
        });
        expect(refused).toBeNull();
        expect(await getLanguageWish(sql, movie)).toMatchObject({
            requesterUserId: alice,
            audio: ['original'],
            requestId: 2,
        });
        expect((await sql`SELECT 1 FROM arr_language_wishes`).length).toBe(1);
    });

    it('an admin edit survives a later write by the owner and by another requester', async () => {
        await upsertRequesterLanguageWish(sql, { ...base, requestId: 7, userId: alice });
        const { wish: edited, before } = await upsertAdminLanguageWish(sql, {
            ...movie,
            audio: ['ja'],
            subtitles: ['es'],
            updatedBy: admin,
        });
        expect(before).toMatchObject({ audio: ['de'], adminSet: false, requesterUserId: alice });
        expect(edited).toMatchObject({
            requesterUserId: alice,
            requestId: 7,
            adminSet: true,
            audio: ['ja'],
            subtitles: ['es'],
            updatedBy: admin,
        });
        for (const userId of [alice, bob]) {
            expect(
                await upsertRequesterLanguageWish(sql, { ...base, audio: ['fr'], requestId: 9, userId }),
            ).toBeNull();
        }
        expect(
            await updateRequesterLanguageWish(sql, { ...base, audio: ['fr'], userId: alice }),
        ).toBeNull();
        expect(await getLanguageWish(sql, movie)).toMatchObject({
            audio: ['ja'],
            subtitles: ['es'],
            adminSet: true,
        });
    });

    it("the owner's delete of an admin-set wish is a no-op; their own plain wish is removed", async () => {
        await upsertRequesterLanguageWish(sql, { ...base, userId: alice });
        await upsertAdminLanguageWish(sql, { ...movie, audio: ['ja'], subtitles: [], updatedBy: admin });
        expect(await deleteOwnLanguageWish(sql, movie, alice)).toBe(false);
        expect(await getLanguageWish(sql, movie)).not.toBeNull();
        expect(await deleteLanguageWish(sql, movie)).toBe(true);

        await upsertRequesterLanguageWish(sql, { ...base, userId: alice });
        expect(await deleteOwnLanguageWish(sql, movie, bob)).toBe(false);
        expect(await deleteOwnLanguageWish(sql, movie, alice)).toBe(true);
        expect(await getLanguageWish(sql, movie)).toBeNull();
    });

    it('update-only never creates a wish', async () => {
        expect(await updateRequesterLanguageWish(sql, { ...base, userId: alice })).toBeNull();
        expect(await getLanguageWish(sql, movie)).toBeNull();
    });

    it('an admin may set a wish for a title nobody requested (no owner)', async () => {
        const { wish, before } = await upsertAdminLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 5,
            audio: ['fr'],
            subtitles: [],
            updatedBy: admin,
        });
        expect(before).toBeNull();
        expect(wish).toMatchObject({ requesterUserId: null, adminSet: true });
        // A requester cannot take it over.
        expect(
            await upsertRequesterLanguageWish(sql, {
                mediaType: 'movie',
                tmdbId: 5,
                audio: ['de'],
                subtitles: [],
                userId: alice,
            }),
        ).toBeNull();
    });

    it('an admin who owns a new row keeps that owner; an existing owner is never replaced', async () => {
        const created = await upsertAdminLanguageWish(sql, {
            ...movie,
            audio: ['de'],
            subtitles: [],
            ownerUserId: admin,
            requestId: 4,
            updatedBy: admin,
        });
        expect(created.wish).toMatchObject({ requesterUserId: admin, adminSet: true, requestId: 4 });
        const again = await upsertAdminLanguageWish(sql, {
            ...movie,
            audio: ['fr'],
            subtitles: [],
            ownerUserId: alice,
            updatedBy: admin,
        });
        expect(again.wish).toMatchObject({ requesterUserId: admin, audio: ['fr'] });
    });

    it('removeLanguageWish returns the row it removed, null when there was none', async () => {
        await upsertRequesterLanguageWish(sql, { ...base, userId: alice });
        expect(await removeLanguageWish(sql, movie)).toMatchObject({
            requesterUserId: alice,
            audio: ['de'],
        });
        expect(await removeLanguageWish(sql, movie)).toBeNull();
    });

    it('two requesters racing for the same new title: exactly one row, one owner wins', async () => {
        for (let tmdbId = 7000; tmdbId < 7020; tmdbId++) {
            const key = { mediaType: 'movie', tmdbId } as const;
            const [a, b] = await Promise.all([
                upsertRequesterLanguageWish(sql, { ...key, audio: ['de'], subtitles: [], userId: alice }),
                upsertRequesterLanguageWish(sql, { ...key, audio: ['fr'], subtitles: [], userId: bob }),
            ]);
            expect([a, b].filter(Boolean)).toHaveLength(1);
            const stored = await getLanguageWish(sql, key);
            expect(stored?.requesterUserId).toBe((a ?? b)!.requesterUserId);
            const rows = await sql`SELECT 1 FROM arr_language_wishes WHERE tmdb_id = ${tmdbId}`;
            expect(rows).toHaveLength(1);
        }
    });

    it('an admin write racing a requester write always ends admin-set with the admin languages', async () => {
        for (let tmdbId = 7100; tmdbId < 7120; tmdbId++) {
            const key = { mediaType: 'movie', tmdbId } as const;
            await Promise.all([
                upsertRequesterLanguageWish(sql, { ...key, audio: ['de'], subtitles: [], userId: alice }),
                upsertAdminLanguageWish(sql, { ...key, audio: ['ja'], subtitles: [], updatedBy: admin }),
            ]);
            expect(await getLanguageWish(sql, key)).toMatchObject({ adminSet: true, audio: ['ja'] });
        }
    });

    it('an empty delete by a non-owner or against an admin-set wish removes nothing', async () => {
        await upsertRequesterLanguageWish(sql, { ...base, userId: alice });
        expect(await deleteOwnLanguageWish(sql, movie, bob)).toBe(false);
        await upsertAdminLanguageWish(sql, { ...movie, audio: ['ja'], subtitles: [], updatedBy: admin });
        expect(await deleteOwnLanguageWish(sql, movie, alice)).toBe(false);
        expect(await getLanguageWish(sql, movie)).toMatchObject({ audio: ['ja'] });
    });

    it('the database refuses more than one audio language', async () => {
        await expect(
            sql`INSERT INTO arr_language_wishes (media_type, tmdb_id, audio_languages)
                VALUES ('movie', 2, '["de","en"]'::jsonb)`,
        ).rejects.toMatchObject({ code: '23514' });
    });

    it('the database refuses a language list that is not an array', async () => {
        await expect(
            sql`INSERT INTO arr_language_wishes (media_type, tmdb_id, audio_languages)
                VALUES ('movie', 1, '"de"'::jsonb)`,
        ).rejects.toMatchObject({ code: '23514' });
    });

    it('treats movie and tv with the same TMDB id as different titles', async () => {
        await upsertAdminLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 100,
            audio: ['de'],
            subtitles: [],
            updatedBy: admin,
        });
        expect(await getLanguageWish(sql, { mediaType: 'tv', tmdbId: 100 })).toBeNull();
    });

    it('reads many titles in one query and leaves out titles without a wish', async () => {
        await upsertAdminLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 1,
            audio: ['de'],
            subtitles: [],
            updatedBy: admin,
        });
        await upsertAdminLanguageWish(sql, {
            mediaType: 'tv',
            tmdbId: 1,
            audio: ['fr'],
            subtitles: ['en'],
            updatedBy: admin,
        });
        const wishes = await getLanguageWishes(sql, [
            { mediaType: 'movie', tmdbId: 1 },
            { mediaType: 'tv', tmdbId: 1 },
            { mediaType: 'movie', tmdbId: 2 },
            { mediaType: 'movie', tmdbId: 1 },
        ]);
        expect([...wishes.keys()].sort()).toEqual(['movie:1', 'tv:1']);
        expect(wishes.get(wishMapKey({ mediaType: 'tv', tmdbId: 1 }))?.audio).toEqual(['fr']);
        expect((await getLanguageWishes(sql, [])).size).toBe(0);
    });

    it('reads more than one chunk of titles, finding wishes in every chunk', async () => {
        for (const tmdbId of [3, 2500]) {
            await upsertAdminLanguageWish(sql, {
                mediaType: 'movie',
                tmdbId,
                audio: ['de'],
                subtitles: [],
                updatedBy: admin,
            });
        }
        const keys = Array.from({ length: 2600 }, (_, i) => ({
            mediaType: 'movie' as const,
            tmdbId: i + 1,
        }));
        const wishes = await getLanguageWishes(sql, keys);
        expect([...wishes.keys()].sort()).toEqual(['movie:2500', 'movie:3']);
    });

    it('the batched read works as the very first query of a fresh pool', async () => {
        await upsertAdminLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 8,
            audio: ['de'],
            subtitles: [],
            updatedBy: admin,
        });
        const pool = postgres(getTestDatabaseUrl(), { max: 2, onnotice: () => {} });
        try {
            const wishes = await getLanguageWishes(pool, [
                { mediaType: 'movie', tmdbId: 8 },
                { mediaType: 'tv', tmdbId: 8 },
            ]);
            expect([...wishes.keys()]).toEqual(['movie:8']);
        } finally {
            await pool.end({ timeout: 5 });
        }
    });

    it('deletes a wish', async () => {
        const key = { mediaType: 'movie', tmdbId: 9 } as const;
        await upsertAdminLanguageWish(sql, { ...key, audio: ['de'], subtitles: [], updatedBy: admin });
        expect(await deleteLanguageWish(sql, key)).toBe(true);
        expect(await deleteLanguageWish(sql, key)).toBe(false);
        expect(await getLanguageWish(sql, key)).toBeNull();
    });

    it("the GDPR export carries only the subject's own wishes", async () => {
        await upsertRequesterLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 1,
            requestId: 3,
            userId: alice,
            audio: ['de'],
            subtitles: ['en'],
        });
        await upsertRequesterLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 2,
            userId: bob,
            audio: ['fr'],
            subtitles: [],
        });
        const result = await collectUserExport(sql, derivedUsername(alice));
        expect(result).not.toBeNull();
        const section = result!.language_wishes;
        expect(section.total_count).toBe(1);
        expect(section.rows[0]).toMatchObject({
            media_type: 'movie',
            tmdb_id: 1,
            request_id: 3,
            audio_languages: ['de'],
            subtitle_languages: ['en'],
        });
    });

    it("erasure removes the subject's wishes and keeps everyone else's", async () => {
        await upsertRequesterLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 1,
            userId: alice,
            audio: ['de'],
            subtitles: [],
        });
        await upsertRequesterLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 2,
            userId: bob,
            audio: ['fr'],
            subtitles: [],
        });
        const result = await eraseUserData(sql, alice, derivedUsername(alice));
        expect(result?.userDeleted).toBe(true);
        expect(await getLanguageWish(sql, { mediaType: 'movie', tmdbId: 1 })).toBeNull();
        expect(await getLanguageWish(sql, { mediaType: 'movie', tmdbId: 2 })).not.toBeNull();
    });

    it('erasing an admin who edited a wish keeps the wish and drops only the attribution', async () => {
        await upsertRequesterLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 1,
            userId: alice,
            audio: ['original'],
            subtitles: [],
        });
        await upsertAdminLanguageWish(sql, {
            mediaType: 'movie',
            tmdbId: 1,
            audio: ['de'],
            subtitles: [],
            updatedBy: admin,
        });
        const result = await eraseUserData(sql, admin, derivedUsername(admin));
        expect(result?.userDeleted).toBe(true);
        expect(await getLanguageWish(sql, { mediaType: 'movie', tmdbId: 1 })).toMatchObject({
            requesterUserId: alice,
            audio: ['de'],
            adminSet: true,
            updatedBy: null,
        });
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Integration tests for `series-preference.service.ts`: the one writer of a
 * user's per-series choice (following / muted / none).
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../tests/integration/helpers/cleanup.js';
import {
    createAndInsertTestSeries,
    generateTestUserId,
    ensureTestUser,
} from '../../../../tests/integration/fixtures/index.js';
import { toUserId } from '$lib/shared/user-id.js';
import { countUnread } from '$lib/server/database/queries/user-notifications.queries.js';
import {
    getSeriesPreference,
    clearSeriesFollow,
    clearSeriesMute,
    getStoredSeriesChoice,
    InvalidSeriesPreferenceCursorError,
    listSeriesPreferences,
    setSeriesPreference,
} from './series-preference.service.js';

describe('series-preference.service', () => {
    let sql: postgres.Sql;

    beforeAll(async () => {
        sql = getTestDb();
    });

    afterAll(async () => {
        await closeTestDb();
    });

    beforeEach(async () => {
        await truncateTables(sql, [
            ...TEST_TABLES.media,
            ...TEST_TABLES.userData,
            ...TEST_TABLES.preferences,
        ]);
        await sql`DELETE FROM user_notifications`;
    });

    async function newUser(): Promise<string> {
        const userId = generateTestUserId();
        await ensureTestUser(sql, userId);
        return userId;
    }

    async function newSeries(): Promise<string> {
        const series = await createAndInsertTestSeries(sql, {
            seasonCount: 1,
            episodesPerSeason: 3,
        });
        return series.seriesId;
    }

    async function flagRows(
        userId: string,
        flagType: string,
    ): Promise<{ target_id: string; target_type: string; created_at: Date }[]> {
        return sql<{ target_id: string; target_type: string; created_at: Date }[]>`
            SELECT target_id, target_type, created_at FROM user_media_flags
            WHERE user_id = ${userId}::uuid AND flag_type = ${flagType}
            ORDER BY created_at
        `;
    }

    async function seedNotification(userId: string, seriesId: string): Promise<string> {
        const [row] = await sql<{ id: string }[]>`
            INSERT INTO user_notifications (user_id, kind, payload)
            VALUES (
                ${userId}::uuid,
                'library.new_episode',
                ${sql.json({ seriesId, mediaId: crypto.randomUUID(), frameId: 1 })}
            )
            RETURNING id::text AS id
        `;
        return row!.id;
    }

    async function readAt(id: string): Promise<Date | null> {
        const [row] = await sql<{ read_at: Date | null }[]>`
            SELECT read_at FROM user_notifications WHERE id = ${id}::uuid
        `;
        return row!.read_at;
    }

    async function watchTwice(userId: string, seriesId: string): Promise<void> {
        const episodes = await sql<{ id: string }[]>`
            SELECT ep.id::text AS id
            FROM media_items season
            JOIN media_items ep ON ep.parent_id = season.id AND ep.media_type = 'episode'
            WHERE season.parent_id = ${seriesId}::uuid AND season.media_type = 'season'
            ORDER BY ep.episode_number
            LIMIT 2
        `;
        for (const [i, ep] of episodes.entries()) {
            // Ten minutes apart: two viewing moments.
            const at = new Date(Date.now() - (i + 1) * 10 * 60 * 1000);
            await sql`
                INSERT INTO user_media_state (user_id, media_id, is_watched, last_watched_at)
                VALUES (${userId}::uuid, ${ep.id}::uuid, true, ${at})
            `;
        }
    }

    describe('setSeriesPreference', () => {
        it('muted removes follow, follow removes mute', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            const uid = toUserId(userId);

            await setSeriesPreference(sql, uid, seriesId, 'following');
            expect(await flagRows(userId, 'series_episode_notifications')).toHaveLength(1);
            expect(await flagRows(userId, 'series_excluded')).toHaveLength(0);

            const muted = await setSeriesPreference(sql, uid, seriesId, 'muted');
            expect(muted.choice).toBe('muted');
            expect(muted.effective).toBe('muted');
            expect(await flagRows(userId, 'series_episode_notifications')).toHaveLength(0);
            expect(await flagRows(userId, 'series_excluded')).toHaveLength(1);

            const followed = await setSeriesPreference(sql, uid, seriesId, 'following');
            expect(followed).toMatchObject({
                choice: 'following',
                effective: 'following',
                reason: 'explicit',
            });
            expect(await flagRows(userId, 'series_episode_notifications')).toHaveLength(1);
            expect(await flagRows(userId, 'series_excluded')).toHaveLength(0);
        });

        it('leaving muted removes the tv:<tmdb> mute that resolves to the series', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            await sql`DELETE FROM external_ids WHERE media_id = ${seriesId}::uuid`;
            await sql`
                INSERT INTO external_ids (media_id, provider, external_id, media_type)
                VALUES (${seriesId}::uuid, 'tmdb', '880011', 'tv')
            `;
            await sql`
                INSERT INTO user_media_flags (user_id, target_id, target_type, flag_type)
                VALUES (${userId}::uuid, 'tv:880011', 'tmdb_tv', 'series_excluded')
            `;
            const uid = toUserId(userId);
            expect((await getStoredSeriesChoice(sql, uid, seriesId)).choice).toBe('muted');

            const result = await setSeriesPreference(sql, uid, seriesId, 'none');

            expect(result.choice).toBe('none');
            expect(await flagRows(userId, 'series_excluded')).toHaveLength(0);
        });

        it("muted marks only this user's and this series' unread new-episode notifications read", async () => {
            const u = await newUser();
            const v = await newUser();
            const a = await newSeries();
            const b = await newSeries();
            const uA = await seedNotification(u, a);
            const uB = await seedNotification(u, b);
            const vA = await seedNotification(v, a);

            await setSeriesPreference(sql, toUserId(u), a, 'muted');

            expect(await readAt(uA)).not.toBeNull();
            expect(await readAt(uB)).toBeNull();
            expect(await readAt(vA)).toBeNull();
        });

        it('setting an unchanged follow or none is a no-op', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            const uid = toUserId(userId);
            await setSeriesPreference(sql, uid, seriesId, 'following');
            const [before] = await flagRows(userId, 'series_episode_notifications');

            await setSeriesPreference(sql, uid, seriesId, 'following');

            const [after] = await flagRows(userId, 'series_episode_notifications');
            expect(after?.created_at.getTime()).toBe(before?.created_at.getTime());
            await setSeriesPreference(sql, uid, seriesId, 'none');
            await setSeriesPreference(sql, uid, seriesId, 'none');
            expect(await flagRows(userId, 'series_episode_notifications')).toHaveLength(0);
            expect(await flagRows(userId, 'series_excluded')).toHaveLength(0);
        });

        it('muting an already muted series refreshes the mute time and marks new notifications read', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            const uid = toUserId(userId);
            await setSeriesPreference(sql, uid, seriesId, 'muted');
            await sql`
                UPDATE user_media_flags SET created_at = NOW() - INTERVAL '10 days'
                WHERE user_id = ${userId}::uuid AND flag_type = 'series_excluded'
            `;
            const later = await seedNotification(userId, seriesId);

            await setSeriesPreference(sql, uid, seriesId, 'muted');

            const rows = await flagRows(userId, 'series_excluded');
            expect(rows).toHaveLength(1);
            expect(Date.now() - rows[0]!.created_at.getTime()).toBeLessThan(60_000);
            expect(await readAt(later)).not.toBeNull();
        });

        it('muting a series whose mute is keyed by tmdb id rewrites it to the catalog key', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            await sql`DELETE FROM external_ids WHERE media_id = ${seriesId}::uuid`;
            await sql`
                INSERT INTO external_ids (media_id, provider, external_id, media_type)
                VALUES (${seriesId}::uuid, 'tmdb', '880022', 'tv')
            `;
            await sql`
                INSERT INTO user_media_flags (user_id, target_id, target_type, flag_type)
                VALUES (${userId}::uuid, 'tv:880022', 'tmdb_tv', 'series_excluded')
            `;
            const uid = toUserId(userId);

            await setSeriesPreference(sql, uid, seriesId, 'muted');

            const rows = await flagRows(userId, 'series_excluded');
            expect(rows).toEqual([
                expect.objectContaining({ target_id: seriesId, target_type: 'series' }),
            ]);
            const listed = await listSeriesPreferences(sql, uid, { choice: 'muted', limit: 10 });
            expect(listed.items.map((i) => i.seriesId)).toEqual([seriesId]);
        });

        it('muting reduces the unread new-episode count at once', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            await seedNotification(userId, seriesId);
            await seedNotification(userId, seriesId);
            expect(await countUnread(sql, userId)).toBe(2);

            await setSeriesPreference(sql, toUserId(userId), seriesId, 'muted');

            expect(await countUnread(sql, userId)).toBe(0);
        });

        it('concurrent follow and mute leave exactly one flag', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            const uid = toUserId(userId);

            await Promise.all([
                setSeriesPreference(sql, uid, seriesId, 'following'),
                setSeriesPreference(sql, uid, seriesId, 'muted'),
            ]);

            const follows = await flagRows(userId, 'series_episode_notifications');
            const mutes = await flagRows(userId, 'series_excluded');
            expect(follows.length + mutes.length).toBe(1);
        });

        it('a legacy row holding both flags is repaired by setting the same choice', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            await sql`
                INSERT INTO user_media_flags (user_id, target_id, target_type, flag_type)
                VALUES (${userId}::uuid, ${seriesId}, 'series', 'series_excluded'),
                       (${userId}::uuid, ${seriesId}, 'series', 'series_episode_notifications')
            `;
            const uid = toUserId(userId);
            expect((await getStoredSeriesChoice(sql, uid, seriesId)).choice).toBe('following');

            await setSeriesPreference(sql, uid, seriesId, 'following');

            expect(await flagRows(userId, 'series_excluded')).toHaveLength(0);
            expect(await flagRows(userId, 'series_episode_notifications')).toHaveLength(1);
        });

        it('auto_following after unfollow', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            const uid = toUserId(userId);
            await watchTwice(userId, seriesId);
            await setSeriesPreference(sql, uid, seriesId, 'following');

            const result = await setSeriesPreference(sql, uid, seriesId, 'none');

            expect(result).toMatchObject({
                choice: 'none',
                effective: 'auto_following',
                reason: 'watched',
                watchedEpisodeCount: 2,
            });
            expect((await getSeriesPreference(sql, uid, seriesId)).choice).toBe('none');
        });
    });

    describe('clearSeriesFollow / clearSeriesMute', () => {
        async function legacyBoth(userId: string, seriesId: string): Promise<void> {
            await sql`DELETE FROM external_ids WHERE media_id = ${seriesId}::uuid`;
            await sql`
                INSERT INTO external_ids (media_id, provider, external_id, media_type)
                VALUES (${seriesId}::uuid, 'tmdb', '880033', 'tv')
            `;
            await sql`
                INSERT INTO user_media_flags (user_id, target_id, target_type, flag_type)
                VALUES (${userId}::uuid, ${seriesId}, 'series', 'series_episode_notifications'),
                       (${userId}::uuid, ${seriesId}, 'series', 'series_excluded'),
                       (${userId}::uuid, 'tv:880033', 'tmdb_tv', 'series_excluded')
            `;
        }

        it('clearSeriesFollow deletes only the follow', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            await legacyBoth(userId, seriesId);

            await clearSeriesFollow(sql, toUserId(userId), seriesId);

            expect(await flagRows(userId, 'series_episode_notifications')).toHaveLength(0);
            expect(await flagRows(userId, 'series_excluded')).toHaveLength(2);
        });

        it('clearSeriesMute deletes the mute under every key and keeps the follow', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            await legacyBoth(userId, seriesId);

            await clearSeriesMute(sql, toUserId(userId), seriesId);

            expect(await flagRows(userId, 'series_excluded')).toHaveLength(0);
            expect(await flagRows(userId, 'series_episode_notifications')).toHaveLength(1);
        });

        it('a clear running beside a follow never erases the follow', async () => {
            const userId = await newUser();
            const seriesId = await newSeries();
            const uid = toUserId(userId);
            await setSeriesPreference(sql, uid, seriesId, 'muted');

            await Promise.all([
                clearSeriesMute(sql, uid, seriesId),
                setSeriesPreference(sql, uid, seriesId, 'following'),
            ]);

            // Either order is fine for the mute, but a follow written first must survive
            // only if it ran after the clear; the end state is never both flags.
            const follows = await flagRows(userId, 'series_episode_notifications');
            const mutes = await flagRows(userId, 'series_excluded');
            expect(follows.length).toBe(1);
            expect(mutes.length).toBe(0);
        });
    });

    describe('listSeriesPreferences', () => {
        it('reports a deleted series as unavailable with an empty title', async () => {
            const userId = await newUser();
            const gone = await newSeries();
            const kept = await newSeries();
            const uid = toUserId(userId);
            await setSeriesPreference(sql, uid, gone, 'muted');
            await setSeriesPreference(sql, uid, kept, 'muted');
            await sql`DELETE FROM media_items WHERE id = ${gone}::uuid`;

            const { items, nextCursor } = await listSeriesPreferences(sql, uid, {
                choice: 'muted',
                limit: 10,
            });

            expect(nextCursor).toBeNull();
            expect(items.find((i) => i.seriesId === gone)).toEqual({
                seriesId: gone,
                title: '',
                available: false,
            });
            expect(items.find((i) => i.seriesId === kept)?.available).toBe(true);
        });

        it('rejects a cursor with an impossible timestamp', async () => {
            const userId = await newUser();
            const cursor = Buffer.from(
                JSON.stringify(['2026-13-45 99:99:99+00', crypto.randomUUID()]),
            ).toString('base64url');

            await expect(
                listSeriesPreferences(sql, toUserId(userId), {
                    choice: 'muted',
                    limit: 5,
                    cursor,
                }),
            ).rejects.toBeInstanceOf(InvalidSeriesPreferenceCursorError);
        });

        it('orders newest first and pages with a cursor covering every row once', async () => {
            const userId = await newUser();
            const uid = toUserId(userId);
            const ids: string[] = [];
            for (let i = 0; i < 3; i++) {
                const id = await newSeries();
                ids.push(id);
                await setSeriesPreference(sql, uid, id, 'following');
            }
            // Same timestamp for two rows exercises the id tie-break.
            await sql`
                UPDATE user_media_flags SET created_at = (
                    SELECT created_at FROM user_media_flags
                    WHERE user_id = ${userId}::uuid AND target_id = ${ids[1]!}
                )
                WHERE user_id = ${userId}::uuid AND target_id = ${ids[2]!}
            `;
            const expected = await sql<{ target_id: string }[]>`
                SELECT target_id FROM user_media_flags
                WHERE user_id = ${userId}::uuid AND flag_type = 'series_episode_notifications'
                ORDER BY created_at DESC, id
            `;

            const seen: string[] = [];
            let cursor: string | undefined;
            for (let page = 0; page < 5; page++) {
                const res = await listSeriesPreferences(sql, uid, {
                    choice: 'following',
                    limit: 1,
                    cursor,
                });
                seen.push(...res.items.map((i) => i.seriesId));
                if (!res.nextCursor) break;
                cursor = res.nextCursor;
            }

            expect(seen).toEqual(expected.map((r) => r.target_id));
            expect(new Set(seen).size).toBe(3);
        });
    });
});

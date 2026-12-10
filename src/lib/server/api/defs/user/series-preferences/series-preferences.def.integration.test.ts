// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Integration tests for `/api/v1/me/series-preferences` (list) and
 * `/api/v1/me/series-preferences/{seriesId}` (GET, PUT). The defs run through
 * `mount()` (auth + request validation) against the real service and database;
 * only the media-access verdict is controlled, via `deniedIds`.
 */

import type { RequestEvent } from '@sveltejs/kit';
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import type postgres from 'postgres';
import { toUserId } from '$lib/shared/user-id.js';
import type { UserContext } from '$lib/server/types.js';
import {
    getTestDb,
    closeTestDb,
} from '../../../../../../../tests/integration/setup/test-database.js';
import {
    truncateTables,
    TEST_TABLES,
} from '../../../../../../../tests/integration/helpers/cleanup.js';
import {
    createAndInsertTestMovie,
    createAndInsertTestSeries,
    ensureTestUser,
    generateTestUserId,
} from '../../../../../../../tests/integration/fixtures/index.js';

const deniedIds = vi.hoisted(() => new Set<string>());

vi.mock('$lib/server/database/connection.js', async (importOriginal) => {
    const mod = await importOriginal<typeof import('$lib/server/database/connection.js')>();
    const { getTestDb: getSql } =
        await import('../../../../../../../tests/integration/setup/test-database.js');
    return { ...mod, getDb: () => getSql() };
});
vi.mock('$lib/server/middleware/media-access.js', () => ({
    checkMediaAccess: (_sql: unknown, id: string): Promise<boolean> =>
        Promise.resolve(!deniedIds.has(id)),
    checkMediaAccessBatch: (_sql: unknown, ids: readonly string[]): Promise<Set<string>> =>
        Promise.resolve(new Set(ids.filter((id) => !deniedIds.has(id)))),
}));

const { mount } = await import('$lib/server/api/mount.js');
const { def: listDef } = await import('./index.js');
const { def: oneDef } = await import('./[seriesId].js');
const { def: followDef } = await import('../series-follows/[seriesId].js');

const list = mount(listDef, { surface: 'v1' });
const one = mount(oneDef, { surface: 'v1' });
const follow = mount(followDef, { surface: 'v1' });

interface Pref {
    choice: string;
    effective: string;
    reason: string;
    watchedEpisodeCount: number;
}

function userContext(userId: string): UserContext {
    return {
        userId: toUserId(userId),
        username: `sfp-${userId.slice(0, 8)}`,
        groups: '',
        userGroups: [],
        hasWatchPermission: true,
        hasLiveTvPermission: false,
        hasRequestPermission: false,
        ownerIsAdmin: false,
        maxAgeRating: null,
        isAgeRestricted: false,
        isModerator: false,
        liveTvPriority: 'low',
    };
}

function event(
    userId: string | null,
    method: string,
    path: string,
    opts: { params?: Record<string, string>; body?: unknown } = {},
): RequestEvent {
    const url = new URL(`http://localhost/api/v1/me/series-preferences${path}`);
    return {
        url,
        params: opts.params ?? {},
        route: { id: null },
        locals: userId ? { user: userContext(userId) } : {},
        request: new Request(url, {
            method,
            headers: { 'content-type': 'application/json' },
            body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        }),
        cookies: { get: () => undefined, getAll: () => [], set: vi.fn(), delete: vi.fn() },
        fetch: vi.fn(),
        getClientAddress: () => '127.0.0.1',
        setHeaders: vi.fn(),
    } as unknown as RequestEvent;
}

describe('/api/v1/me/series-preferences', () => {
    let sql: postgres.Sql;
    let userId: string;

    beforeAll(() => {
        sql = getTestDb();
    });
    afterAll(async () => {
        await closeTestDb();
    });
    beforeEach(async () => {
        deniedIds.clear();
        await truncateTables(sql, [
            ...TEST_TABLES.media,
            ...TEST_TABLES.userData,
            ...TEST_TABLES.preferences,
        ]);
        userId = generateTestUserId();
        await ensureTestUser(sql, userId);
    });

    async function newSeries(): Promise<string> {
        return (await createAndInsertTestSeries(sql, { seasonCount: 1, episodesPerSeason: 3 }))
            .seriesId;
    }
    const put = async (
        seriesId: string,
        body: unknown,
        user: string | null = userId,
    ): Promise<Response> =>
        one.PUT!(event(user, 'PUT', `/${seriesId}`, { params: { seriesId }, body }));
    const get = async (seriesId: string, user: string | null = userId): Promise<Response> =>
        one.GET!(event(user, 'GET', `/${seriesId}`, { params: { seriesId } }));
    const listFor = async (query: string): Promise<Response> =>
        list.GET!(event(userId, 'GET', `?${query}`));
    async function flagCount(): Promise<number> {
        const rows = await sql<{ n: number }[]>`
            SELECT count(*)::int AS n FROM user_media_flags WHERE user_id = ${userId}::uuid
        `;
        return rows[0].n;
    }

    it('PUT muted then GET returns muted with counts', async () => {
        const seriesId = await newSeries();
        const res = await put(seriesId, { choice: 'muted' });
        expect(res.status).toBe(200);
        expect((await res.json()) as Pref).toEqual({
            choice: 'muted',
            effective: 'muted',
            reason: 'none',
            watchedEpisodeCount: 0,
        });
        const read = await get(seriesId);
        expect(read.status).toBe(200);
        expect(((await read.json()) as Pref).choice).toBe('muted');
    });

    it('non-uuid → 400', async () => {
        const res = await get('not-a-uuid');
        expect(res.status).toBe(400);
        const upper = await put((await newSeries()).toUpperCase(), { choice: 'muted' });
        expect(upper.status).toBe(400);
    });

    it('movie uuid → 404', async () => {
        const movie = await createAndInsertTestMovie(sql);
        expect((await get(movie.id)).status).toBe(404);
        expect((await put(movie.id, { choice: 'muted' })).status).toBe(404);
        expect(await flagCount()).toBe(0);
    });

    it('unknown series uuid → 404', async () => {
        expect((await put(crypto.randomUUID(), { choice: 'none' })).status).toBe(404);
    });

    it('PUT following without access → 404', async () => {
        const seriesId = await newSeries();
        deniedIds.add(seriesId);
        expect((await put(seriesId, { choice: 'following' })).status).toBe(404);
        expect((await get(seriesId)).status).toBe(404);
        expect(await flagCount()).toBe(0);
    });

    it('PUT muted without access and no row → 404, no flag row written', async () => {
        const seriesId = await newSeries();
        deniedIds.add(seriesId);
        expect((await put(seriesId, { choice: 'muted' })).status).toBe(404);
        expect((await put(seriesId, { choice: 'none' })).status).toBe(404);
        expect(await flagCount()).toBe(0);
    });

    it('PUT none without access with an existing mute → 200, watchedEpisodeCount 0, reason none', async () => {
        const seriesId = await newSeries();
        expect((await put(seriesId, { choice: 'muted' })).status).toBe(200);
        deniedIds.add(seriesId);
        const res = await put(seriesId, { choice: 'none' });
        expect(res.status).toBe(200);
        expect((await res.json()) as Pref).toEqual({
            choice: 'none',
            effective: 'neutral',
            reason: 'none',
            watchedEpisodeCount: 0,
        });
        expect(await flagCount()).toBe(0);
    });

    describe('deleted series (no media row left)', () => {
        async function deletedSeriesWithMute(): Promise<string> {
            const seriesId = crypto.randomUUID();
            await sql`
                INSERT INTO user_media_flags (user_id, target_id, target_type, flag_type)
                VALUES (${userId}::uuid, ${seriesId}, 'series', 'series_excluded')
            `;
            return seriesId;
        }

        it('PUT none with a stored mute → 200 neutral and the flag is gone', async () => {
            const seriesId = await deletedSeriesWithMute();
            const res = await put(seriesId, { choice: 'none' });
            expect(res.status).toBe(200);
            expect((await res.json()) as Pref).toEqual({
                choice: 'none',
                effective: 'neutral',
                reason: 'none',
                watchedEpisodeCount: 0,
            });
            expect(await flagCount()).toBe(0);
        });

        it('PUT none with no row → 404', async () => {
            expect((await put(crypto.randomUUID(), { choice: 'none' })).status).toBe(404);
        });

        it('PUT muted or following → 404 and nothing is written', async () => {
            const seriesId = await deletedSeriesWithMute();
            expect((await put(seriesId, { choice: 'muted' })).status).toBe(404);
            expect((await put(seriesId, { choice: 'following' })).status).toBe(404);
            expect(await flagCount()).toBe(1);
            const fresh = crypto.randomUUID();
            expect((await put(fresh, { choice: 'muted' })).status).toBe(404);
            expect((await put(fresh, { choice: 'following' })).status).toBe(404);
            expect(await flagCount()).toBe(1);
        });
    });

    it('extra body field → 422', async () => {
        const seriesId = await newSeries();
        expect((await put(seriesId, { choice: 'muted', extra: 1 })).status).toBe(422);
        expect((await put(seriesId, { choice: 'bogus' })).status).toBe(422);
        expect(await flagCount()).toBe(0);
    });

    it('list without choice → 400', async () => {
        expect((await listFor('')).status).toBe(400);
        expect((await listFor('choice=none')).status).toBe(400);
        expect((await listFor('choice=muted&cursor=garbage')).status).toBe(400);
    });

    it('list pages by cursor', async () => {
        const ids = [await newSeries(), await newSeries(), await newSeries()];
        for (const id of ids) {
            expect((await put(id, { choice: 'muted' })).status).toBe(200);
        }
        const first = await listFor('choice=muted&limit=2');
        expect(first.status).toBe(200);
        const firstBody = (await first.json()) as {
            items: { seriesId: string; title: string; available: boolean }[];
            page: { limit: number; nextCursor: string | null };
        };
        expect(firstBody.items).toHaveLength(2);
        expect(firstBody.page.limit).toBe(2);
        expect(firstBody.page.nextCursor).toEqual(expect.any(String));
        const second = await listFor(
            `choice=muted&limit=2&cursor=${encodeURIComponent(firstBody.page.nextCursor!)}`,
        );
        const secondBody = (await second.json()) as typeof firstBody;
        expect(secondBody.items).toHaveLength(1);
        expect(secondBody.page.nextCursor).toBeNull();
        const seen = [...firstBody.items, ...secondBody.items].map((i) => i.seriesId);
        expect(new Set(seen)).toEqual(new Set(ids));
        expect(firstBody.items.every((i) => i.available && i.title !== '')).toBe(true);
        expect((await listFor('choice=following')).status).toBe(200);
    });

    it('list hides the title of a series the user can no longer access', async () => {
        const denied = await newSeries();
        const allowed = await newSeries();
        expect((await put(denied, { choice: 'muted' })).status).toBe(200);
        expect((await put(allowed, { choice: 'muted' })).status).toBe(200);
        deniedIds.add(denied);

        const res = await listFor('choice=muted');
        const body = (await res.json()) as {
            items: { seriesId: string; title: string; available: boolean }[];
        };

        expect(body.items.find((i) => i.seriesId === denied)).toEqual({
            seriesId: denied,
            title: '',
            available: false,
        });
        const ok = body.items.find((i) => i.seriesId === allowed);
        expect(ok?.available).toBe(true);
        expect(ok?.title).not.toBe('');
    });

    it('a crafted cursor with an impossible timestamp → 400', async () => {
        const cursor = Buffer.from(
            JSON.stringify(['2026-13-45 99:99:99+00', crypto.randomUUID()]),
        ).toString('base64url');
        expect((await listFor(`choice=muted&cursor=${cursor}`)).status).toBe(400);
    });

    it('DELETE /series-follows on a legacy row holding both flags removes only the follow', async () => {
        const seriesId = await newSeries();
        await sql`
            INSERT INTO user_media_flags (user_id, target_id, target_type, flag_type)
            VALUES (${userId}::uuid, ${seriesId}, 'series', 'series_episode_notifications'),
                   (${userId}::uuid, ${seriesId}, 'series', 'series_excluded')
        `;

        const res = await follow.DELETE!(
            event(userId, 'DELETE', `/${seriesId}`, { params: { seriesId } }),
        );

        expect(res.status).toBe(204);
        const rows = await sql<{ flag_type: string }[]>`
            SELECT flag_type FROM user_media_flags WHERE user_id = ${userId}::uuid
        `;
        expect(rows.map((r) => r.flag_type)).toEqual(['series_excluded']);
    });

    it('anonymous → 401', async () => {
        const seriesId = await newSeries();
        expect((await get(seriesId, null)).status).toBe(401);
        expect((await put(seriesId, { choice: 'muted' }, null)).status).toBe(401);
        expect((await list.GET!(event(null, 'GET', '?choice=muted'))).status).toBe(401);
    });
});

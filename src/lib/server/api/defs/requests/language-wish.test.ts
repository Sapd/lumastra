// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * GET/PUT/DELETE /api/requests/language-wish: 404 while FEATURE_ARR_ADMIN_TOOLS
 * is off, a user sees and changes only their own wish, a full admin any title's
 * (a moderator is not an admin), and a request id is checked against Seerr.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { toUserId } from '$lib/shared/user-id.js';

const cfg = vi.hoisted(() => ({
    on: true,
    audio: ['de', 'original'] as string[],
    subtitles: ['en', 'fr'] as string[],
}));
const store = vi.hoisted(() => new Map<string, Record<string, unknown>>());
const seerr = vi.hoisted(() => ({
    resolveUserLink: vi.fn(),
    getRequestById: vi.fn(),
}));
const auditLog = vi.hoisted(() => vi.fn());
const limiter = vi.hoisted(() => ({ allowed: true }));

vi.mock('$lib/server/config.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('$lib/server/config.js')>();
    const config = new Proxy(actual.config, {
        get(target, prop, receiver) {
            if (prop === 'FEATURE_ARR_ADMIN_TOOLS') return cfg.on;
            if (prop === 'WANTED_AUDIO_LANGUAGES') return cfg.audio;
            if (prop === 'WANTED_SUBTITLE_LANGUAGES') return cfg.subtitles;
            return Reflect.get(target, prop, receiver);
        },
    });
    return { ...actual, config };
});
vi.mock('$lib/server/database/connection.js', () => ({ getDb: () => ({}) }));
vi.mock('$lib/server/utils/audit-log.js', () => ({
    auditLog,
    auditActor: () => ({ username: 'admin', kind: 'session' }),
}));
vi.mock('$lib/server/jellyseerr.js', () => ({
    jellyseerrClient: seerr,
    RequestStatus: { PENDING_APPROVAL: 1, APPROVED: 2, DECLINED: 3, FAILED: 4, COMPLETED: 5 },
}));
vi.mock('$lib/server/middleware/valkey-rate-limit.js', () => ({
    checkRateLimit: async () => ({ allowed: limiter.allowed, resetAt: 1_900_000_000 }),
}));
vi.mock('$lib/server/database/queries/arr-language-wishes.queries.js', () => {
    type Key = { mediaType: string; tmdbId: number };
    type Row = Record<string, unknown> & { requesterUserId: string | null; adminSet: boolean };
    const k = (key: Key) => `${key.mediaType}:${key.tmdbId}`;
    const row = (key: Key, v: Partial<Row>): Row => ({
        mediaType: key.mediaType,
        tmdbId: key.tmdbId,
        requestId: null,
        requesterUserId: null,
        audio: [],
        subtitles: [],
        adminSet: false,
        updatedBy: null,
        createdAt: '2026-12-16T10:00:00.000Z',
        updatedAt: '2026-12-16T10:00:00.000Z',
        ...v,
    });
    // The same rules the SQL statements enforce: ownership never moves, admin-set is admin-only.
    return {
        wishMapKey: k,
        getLanguageWishes: vi.fn(),
        getLanguageWish: async (_s: unknown, key: Key) => store.get(k(key)) ?? null,
        deleteOwnLanguageWish: async (_s: unknown, key: Key, userId: string) => {
            const old = store.get(k(key)) as Row | undefined;
            if (!old || old.requesterUserId !== userId || old.adminSet) return false;
            return store.delete(k(key));
        },
        removeLanguageWish: async (_s: unknown, key: Key) => {
            const old = (store.get(k(key)) as Row | undefined) ?? null;
            store.delete(k(key));
            return old;
        },
        upsertAdminLanguageWish: async (_s: unknown, input: Key & Record<string, unknown>) => {
            const old = (store.get(k(input)) as Row | undefined) ?? null;
            const next = row(input, {
                requestId:
                    (input.requestId as number | null) ?? (old?.requestId as number | null) ?? null,
                requesterUserId: old ? old.requesterUserId : ((input.ownerUserId as string) ?? null),
                audio: input.audio as string[],
                subtitles: input.subtitles as string[],
                adminSet: true,
                updatedBy: input.updatedBy as string,
            });
            store.set(k(input), next);
            return { wish: next, before: old };
        },
        upsertRequesterLanguageWish: async (_s: unknown, input: Key & Record<string, unknown>) => {
            const old = store.get(k(input)) as Row | undefined;
            if (old && (old.requesterUserId !== input.userId || old.adminSet)) return null;
            const next = row(input, {
                requestId: (input.requestId as number | null) ?? (old?.requestId as number | null) ?? null,
                requesterUserId: input.userId as string,
                audio: input.audio as string[],
                subtitles: input.subtitles as string[],
                updatedBy: input.userId as string,
            });
            store.set(k(input), next);
            return next;
        },
        updateRequesterLanguageWish: async (_s: unknown, input: Key & Record<string, unknown>) => {
            const old = store.get(k(input)) as Row | undefined;
            if (!old || old.requesterUserId !== input.userId || old.adminSet) return null;
            const next = { ...old, audio: input.audio, subtitles: input.subtitles };
            store.set(k(input), next);
            return next;
        },
    };
});

const { buildPrincipal } = await import('$lib/server/api/principal.js');
const { mount } = await import('$lib/server/api/mount.js');
const { def } = await import('./language-wish.js');

const ALICE = toUserId('00000000-0000-0000-0000-0000000000a1');
const BOB = toUserId('00000000-0000-0000-0000-0000000000b2');
const ADMIN = toUserId('00000000-0000-0000-0000-0000000000c3');
const MOD = toUserId('00000000-0000-0000-0000-0000000000d4');
const GUEST = toUserId('00000000-0000-0000-0000-0000000000e5');
type Who = 'alice' | 'bob' | 'admin' | 'moderator' | 'guest';
const IDS = { alice: ALICE, bob: BOB, admin: ADMIN, moderator: MOD, guest: GUEST };

const handlers = mount(def, { surface: 'internal' });

function event(who: Who, method: string, path: string, body?: unknown) {
    const url = new URL(`http://localhost${path}`);
    const userId = IDS[who];
    return {
        request: new Request(url, {
            method,
            headers: body === undefined ? {} : { 'content-type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        }),
        url,
        params: {},
        locals: {
            principal: buildPrincipal({
                kind: 'session',
                userId,
                username: who,
                userGroups: who === 'admin' ? ['admins'] : who === 'moderator' ? ['moderators'] : [],
                sessionIsAdmin: who === 'admin',
            }),
            user: {
                userId,
                username: who,
                isModerator: who === 'moderator',
                hasRequestPermission: who !== 'guest',
            },
        },
        cookies: { get: () => undefined },
    } as unknown as RequestEvent;
}

const KEY = '?mediaType=movie&tmdb=603';
const put = (who: Who, body: unknown) =>
    handlers.PUT!(event(who, 'PUT', '/api/requests/language-wish', body));
const get = (who: Who, query = KEY) =>
    handlers.GET!(event(who, 'GET', `/api/requests/language-wish${query}`));
const del = (who: Who) =>
    handlers.DELETE!(event(who, 'DELETE', `/api/requests/language-wish${KEY}`));

/** Seerr says request 55 is `userId`'s, for this title, in `status` (1 pending, 2 approved ...). */
function seerrOwns(userId: number, tmdbId = 603, type = 'movie', status = 1) {
    seerr.resolveUserLink.mockResolvedValue({ state: 'linked', user: { id: userId } });
    seerr.getRequestById.mockResolvedValue({
        id: 55,
        type,
        status,
        media: { tmdbId },
        requestedBy: { id: userId },
    });
}

const wish = (extra: Record<string, unknown> = {}) => ({
    mediaType: 'movie',
    tmdbId: 603,
    audio: ['de'],
    subtitles: ['en'],
    ...extra,
});

beforeEach(() => {
    cfg.on = true;
    cfg.audio = ['de', 'original'];
    cfg.subtitles = ['en', 'fr'];
    limiter.allowed = true;
    store.clear();
    auditLog.mockReset();
    seerr.resolveUserLink.mockReset();
    seerr.getRequestById.mockReset();
});

describe('declaration', () => {
    it('is a signed-in, internal-only endpoint', () => {
        expect(def.auth).toEqual({ kind: 'user' });
        expect(def.visibility).toBe('internal');
        expect(Object.keys(def.handlers).sort()).toEqual(['DELETE', 'GET', 'PUT']);
    });
});

describe('flag off', () => {
    it.each(['GET', 'PUT', 'DELETE'] as const)('%s answers 404 and stores nothing', async (method) => {
        cfg.on = false;
        const res =
            method === 'GET'
                ? await get('alice')
                : method === 'PUT'
                  ? await put('admin', wish())
                  : await del('admin');
        expect(res.status).toBe(404);
        expect(store.size).toBe(0);
    });
});

describe('GET', () => {
    it('offers the server languages, original last when the admin left it out', async () => {
        cfg.audio = ['de'];
        const body = await (await get('alice')).json();
        expect(body.options).toEqual({ audio: ['de', 'original'], subtitles: ['en', 'fr'] });
        expect(body.wish).toBeNull();
        expect(body.locked).toBe(false);
    });

    it('gives no choices to a user who may not request', async () => {
        const body = await (await get('guest')).json();
        expect(body.options).toEqual({ audio: [], subtitles: [] });
    });

    it('rejects a malformed title', async () => {
        expect((await get('alice', '?mediaType=movie&tmdb=abc')).status).toBe(422);
    });

    it('shows a user only their own wish, an admin any, and tells others only that it is locked', async () => {
        seerrOwns(1);
        expect((await put('alice', wish({ requestId: 55 }))).status).toBe(200);
        const mine = await (await get('alice')).json();
        expect(mine.wish).toMatchObject({ audio: ['de'], own: true, adminSet: false });
        expect(mine.locked).toBe(false);
        const theirs = await (await get('bob')).json();
        expect(theirs.wish).toBeNull();
        expect(theirs.locked).toBe(true);
        expect((await (await get('moderator')).json()).wish).toBeNull();
        const admin = await (await get('admin')).json();
        expect(admin.wish).toMatchObject({ audio: ['de'], own: false });
        expect(admin.locked).toBe(false);
    });

    it('an admin-set wish is locked for its owner too, but still shown to them', async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        await put('admin', wish({ audio: ['ja'] }));
        const mine = await (await get('alice')).json();
        expect(mine.wish).toMatchObject({ audio: ['ja'], adminSet: true });
        expect(mine.locked).toBe(true);
    });
});

describe('PUT by a user', () => {
    it('stores the wish of a request Seerr says is theirs, with no change to the create route', async () => {
        seerrOwns(1);
        const res = await put('alice', wish({ requestId: 55 }));
        expect(res.status).toBe(200);
        expect(store.get('movie:603')).toMatchObject({
            requesterUserId: ALICE,
            requestId: 55,
            audio: ['de'],
            subtitles: ['en'],
            adminSet: false,
        });
        expect(auditLog).not.toHaveBeenCalled();
    });

    it.each([
        ['pending', 1],
        ['approved', 2],
    ])('accepts a %s request', async (_n, status) => {
        seerrOwns(1, 603, 'movie', status);
        expect((await put('alice', wish({ requestId: 55 }))).status).toBe(200);
    });

    it.each([
        ['declined', 3],
        ['failed', 4],
        ['completed', 5],
    ])('403s a %s request', async (_n, status) => {
        seerrOwns(1, 603, 'movie', status);
        expect((await put('alice', wish({ requestId: 55 }))).status).toBe(403);
        expect(store.size).toBe(0);
    });

    it("403s a request id that is someone else's, a different title or a different type", async () => {
        seerrOwns(2);
        seerr.resolveUserLink.mockResolvedValue({ state: 'linked', user: { id: 1 } });
        expect((await put('alice', wish({ requestId: 55 }))).status).toBe(403);
        seerrOwns(1, 999);
        expect((await put('alice', wish({ requestId: 55 }))).status).toBe(403);
        seerrOwns(1, 603, 'tv');
        expect((await put('alice', wish({ requestId: 55 }))).status).toBe(403);
        expect(store.size).toBe(0);
    });

    it('403s a user without request permission, before Seerr is asked', async () => {
        expect((await put('guest', wish({ requestId: 55 }))).status).toBe(403);
        expect(seerr.resolveUserLink).not.toHaveBeenCalled();
        expect(store.size).toBe(0);
    });

    it('429s over the limit without asking Seerr', async () => {
        limiter.allowed = false;
        expect((await put('alice', wish({ requestId: 55 }))).status).toBe(429);
        expect(seerr.resolveUserLink).not.toHaveBeenCalled();
    });

    it('answers 409 when there is no wish and no request id', async () => {
        expect((await put('alice', wish())).status).toBe(409);
        expect(store.size).toBe(0);
    });

    it("answers 409 for another user's wish, with or without a request id, leaving it untouched", async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        const before = { ...store.get('movie:603') };
        expect((await put('bob', wish({ audio: ['original'], subtitles: [] }))).status).toBe(409);
        seerrOwns(2);
        expect(
            (await put('bob', wish({ requestId: 56, audio: ['original'], subtitles: [] }))).status,
        ).toBe(409);
        expect(store.get('movie:603')).toEqual(before);
    });

    it('answers a missing wish and a locked one the same way (no existence oracle)', async () => {
        const none = await put('bob', wish({ audio: ['original'] }));
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        const locked = await put('bob', wish({ audio: ['original'] }));
        expect(none.status).toBe(locked.status);
        expect(await none.json()).toEqual(await locked.json());
    });

    it('lets the owner change their wish without a request id, until an admin sets it', async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        expect((await put('alice', wish({ audio: ['original'], subtitles: [] }))).status).toBe(200);
        expect(store.get('movie:603')).toMatchObject({ audio: ['original'], subtitles: [] });
        await put('admin', wish({ audio: ['ja'] }));
        expect((await put('alice', wish({ audio: ['de'] }))).status).toBe(409);
        expect((await put('alice', wish({ audio: ['de'], requestId: 55 }))).status).toBe(409);
        expect(store.get('movie:603')).toMatchObject({ audio: ['ja'], adminSet: true });
    });

    it('503s when Seerr cannot confirm the request, and stores nothing', async () => {
        seerr.resolveUserLink.mockResolvedValue({ state: 'unavailable' });
        expect((await put('alice', wish({ requestId: 55 }))).status).toBe(503);
        expect(store.size).toBe(0);
    });

    it('422s a language the server does not offer, and names why', async () => {
        seerrOwns(1);
        const notOffered = await put('alice', wish({ requestId: 55, audio: ['ja'] }));
        expect(notOffered.status).toBe(422);
        expect(JSON.stringify(await notOffered.json())).toContain('this server offers');
        expect((await put('alice', wish({ requestId: 55, subtitles: ['ja'] }))).status).toBe(422);
        const unknown = await put('alice', wish({ requestId: 55, audio: ['qq'] }));
        expect(unknown.status).toBe(422);
        expect(JSON.stringify(await unknown.json())).toContain('known language');
        expect(store.size).toBe(0);
    });

    it('422s more than one audio language, for a user and for an admin', async () => {
        seerrOwns(1);
        expect((await put('alice', wish({ requestId: 55, audio: ['de', 'original'] }))).status).toBe(
            422,
        );
        expect((await put('admin', wish({ audio: ['de', 'en'] }))).status).toBe(422);
    });

    it('keeps a language already in their stored wish valid after the server stopped offering it', async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        cfg.audio = ['original'];
        cfg.subtitles = ['fr'];
        const res = await put('alice', wish({ audio: ['de'], subtitles: ['en', 'fr'] }));
        expect(res.status).toBe(200);
        expect((await put('alice', wish({ audio: ['ja'] }))).status).toBe(422);
    });

    it('stores an empty axis as the server default, and removes the wish when both are empty', async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55, audio: [], subtitles: ['en'] }));
        expect(store.get('movie:603')).toMatchObject({ audio: [], subtitles: ['en'] });
        const res = await put('alice', wish({ audio: [], subtitles: [] }));
        expect(res.status).toBe(200);
        expect(store.size).toBe(0);
    });

    it('an empty save by someone who owns nothing answers 409, never 200, and removes nothing', async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        const stranger = await put('bob', wish({ audio: [], subtitles: [] }));
        expect(stranger.status).toBe(409);
        expect(store.size).toBe(1);
        await put('admin', wish({ audio: ['ja'] }));
        const locked = await put('alice', wish({ audio: [], subtitles: [] }));
        expect(locked.status).toBe(409);
        expect(store.get('movie:603')).toMatchObject({ audio: ['ja'], adminSet: true });
        store.clear();
        expect((await put('bob', wish({ audio: [], subtitles: [] }))).status).toBe(409);
    });

    it("someone else's or admin-set wish is refused before the limiter and Seerr are asked", async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        seerr.resolveUserLink.mockClear();
        seerr.getRequestById.mockClear();
        limiter.allowed = false; // would be 429 if it got that far
        expect((await put('bob', wish({ requestId: 56 }))).status).toBe(409);
        await put('admin', wish({ audio: ['ja'] }));
        expect((await put('alice', wish({ requestId: 55 }))).status).toBe(409);
        expect(seerr.resolveUserLink).not.toHaveBeenCalled();
        expect(seerr.getRequestById).not.toHaveBeenCalled();
    });

    it('counts languages after normalising: three spellings are one, two languages are too many', async () => {
        seerrOwns(1);
        expect(
            (await put('alice', wish({ requestId: 55, audio: ['de', 'ger', 'deu'] }))).status,
        ).toBe(200);
        expect(store.get('movie:603')).toMatchObject({ audio: ['de'] });
        const tooMany = await put('alice', wish({ requestId: 55, audio: ['de', 'original'] }));
        expect(tooMany.status).toBe(422);
        expect(JSON.stringify(await tooMany.json())).toContain('Too many');
    });

    it('bounds the raw lists in the body schema', async () => {
        const many = Array.from({ length: 21 }, () => 'de');
        expect((await put('admin', wish({ subtitles: many }))).status).toBe(422);
        expect((await put('admin', wish({ audio: many }))).status).toBe(422);
    });

    it('accepts the series alias and stores tv', async () => {
        seerrOwns(1, 603, 'tv');
        const res = await put('alice', wish({ mediaType: 'series', requestId: 55 }));
        expect(res.status).toBe(200);
        expect(store.has('tv:603')).toBe(true);
    });
});

describe('PUT by an admin', () => {
    it("sets any title's wish, keeps the requester, marks it admin-set and audits before/after", async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        const res = await put('admin', wish({ audio: ['ja'], subtitles: ['es'] }));
        expect(res.status).toBe(200);
        expect(store.get('movie:603')).toMatchObject({
            requesterUserId: ALICE,
            audio: ['ja'],
            subtitles: ['es'],
            adminSet: true,
            updatedBy: ADMIN,
        });
        expect(auditLog).toHaveBeenCalledWith(
            'arr.language_wish.set',
            'movie:603',
            expect.anything(),
            expect.objectContaining({
                mediaType: 'movie',
                tmdbId: 603,
                ownerUserId: ALICE,
                before: { audio: ['de'], subtitles: ['en'], adminSet: false },
                after: { audio: ['ja'], subtitles: ['es'], adminSet: true },
            }),
        );
    });

    it('saving both axes empty removes the wish and audits the clear', async () => {
        await put('admin', wish());
        auditLog.mockReset();
        const res = await put('admin', wish({ audio: [], subtitles: [] }));
        expect(res.status).toBe(200);
        expect((await res.json()).wish).toBeNull();
        expect(store.size).toBe(0);
        expect(auditLog).toHaveBeenCalledWith(
            'arr.language_wish.clear',
            'movie:603',
            expect.anything(),
            expect.objectContaining({ before: expect.objectContaining({ audio: ['de'] }), after: null }),
        );
    });

    it('an admin naming their own open request owns a new row; without one the row has no owner', async () => {
        seerrOwns(9);
        seerr.resolveUserLink.mockResolvedValue({ state: 'linked', user: { id: 9 } });
        expect((await put('admin', wish({ requestId: 55 }))).status).toBe(200);
        expect(store.get('movie:603')).toMatchObject({
            requesterUserId: ADMIN,
            adminSet: true,
            requestId: 55,
        });
        store.clear();
        await put('admin', wish());
        expect(store.get('movie:603')).toMatchObject({ requesterUserId: null, adminSet: true });
    });

    it("never changes an existing owner, and refuses a request id that is not the admin's own", async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        seerrOwns(9);
        seerr.resolveUserLink.mockResolvedValue({ state: 'linked', user: { id: 9 } });
        expect((await put('admin', wish({ requestId: 55, audio: ['ja'] }))).status).toBe(200);
        expect(store.get('movie:603')).toMatchObject({ requesterUserId: ALICE, audio: ['ja'] });
        // Seerr says the request is someone else's.
        seerrOwns(2);
        seerr.resolveUserLink.mockResolvedValue({ state: 'linked', user: { id: 9 } });
        expect((await put('admin', wish({ requestId: 55 }))).status).toBe(403);
    });

    it('an empty admin save on a title with no wish logs nothing', async () => {
        const res = await put('admin', wish({ audio: [], subtitles: [] }));
        expect(res.status).toBe(200);
        expect(auditLog).not.toHaveBeenCalled();
    });

    it('a moderator is not an admin', async () => {
        expect((await put('moderator', wish())).status).toBe(409);
        expect(store.size).toBe(0);
    });
});

describe('DELETE', () => {
    it('removes the owner’s own wish, and an admin removes any (audited)', async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        expect((await del('alice')).status).toBe(204);
        expect(store.size).toBe(0);
        await put('admin', wish());
        auditLog.mockReset();
        expect((await del('admin')).status).toBe(204);
        expect(store.size).toBe(0);
        expect(auditLog).toHaveBeenCalledWith(
            'arr.language_wish.clear',
            'movie:603',
            expect.anything(),
            expect.objectContaining({
                mediaType: 'movie',
                tmdbId: 603,
                before: expect.objectContaining({ adminSet: true }),
                after: null,
            }),
        );
    });

    it('is a quiet 204 no-op for anyone else, for an admin-set wish and for a missing one', async () => {
        seerrOwns(1);
        await put('alice', wish({ requestId: 55 }));
        expect((await del('bob')).status).toBe(204);
        expect(store.size).toBe(1);
        await put('admin', wish({ audio: ['ja'] }));
        expect((await del('alice')).status).toBe(204);
        expect(store.get('movie:603')).toMatchObject({ audio: ['ja'] });
        store.clear();
        expect((await del('bob')).status).toBe(204);
        expect(auditLog).toHaveBeenCalledTimes(1); // only the admin's set
    });
});

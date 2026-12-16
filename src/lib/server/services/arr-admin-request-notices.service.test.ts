// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';

const flags = vi.hoisted(() => ({ on: true }));
vi.mock('$lib/server/config.js', () => ({
    config: {
        get FEATURE_ARR_ADMIN_TOOLS() {
            return flags.on;
        },
        ADMIN_GROUPS: ['admin'],
        FORCE_LOCALE: '',
    },
}));

const listPending = vi.hoisted(() => vi.fn());
const pendingCount = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/services/arr-admin-requests.service.js', () => ({
    listPendingRequests: listPending,
    getPendingRequestCount: pendingCount,
}));

vi.mock('$lib/server/database/connection.js', () => ({ getDb: () => ({}) }));

const adminIds = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock('$lib/server/database/queries/access-groups.queries.js', () => ({
    listEffectiveAdminIds: async () => adminIds.ids,
}));

type Published = {
    userId: string;
    kind: string;
    data: Record<string, unknown>;
    skipPush?: boolean;
    skipWebhook?: boolean;
};

// In-memory stand-ins for the Valkey claim and the inbox table.
const store = vi.hoisted(() => ({
    valkeyReady: true,
    claims: new Set<string>(),
    rows: [] as Array<{ userId: string; coalesceKey: string }>,
    published: [] as Array<Published>,
    outcome: 'inserted' as string | Error,
}));
vi.mock('$lib/server/cache/valkey.js', () => ({
    isValkeyReadyFor: () => store.valkeyReady,
    setIfNotExists: async (key: string) => {
        if (store.claims.has(key)) return false;
        store.claims.add(key);
        return true;
    },
    cacheDel: async (key: string) => (store.claims.delete(key) ? 1 : 0),
}));
vi.mock('$lib/server/database/queries/user-notifications.queries.js', () => ({
    hasRecentNotificationWithCoalesceKey: async (
        _sql: unknown,
        p: { userId: string; coalesceKey: string },
    ) => store.rows.some((r) => r.userId === p.userId && r.coalesceKey === p.coalesceKey),
}));
vi.mock('$lib/server/services/notification-events.service.js', () => ({
    publishUserEvent: async (opts: Published) => {
        if (store.outcome instanceof Error) throw store.outcome;
        store.published.push(opts);
        if (store.outcome === 'inserted') {
            store.rows.push({ userId: opts.userId, coalesceKey: String(opts.data.coalesceKey) });
        }
        return store.outcome;
    },
}));

const { getAdminNavRequestCount, notifyAdminsOfNewRequests, MAX_ANNOUNCED_PER_RUN } =
    await import('./arr-admin-request-notices.service.js');

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const run = (extra: { signal?: AbortSignal } = {}) => notifyAdminsOfNewRequests({ now: NOW, ...extra });

function item(id: number, over: Record<string, unknown> = {}) {
    return {
        id,
        mediaType: 'movie',
        title: `Title ${id}`,
        year: 2026,
        posterUrl: null,
        seasons: [],
        requestedBy: 'Alice',
        status: 'pending',
        // Higher ids are newer.
        requestedAt: new Date(NOW - (1000 - id) * 1000).toISOString(),
        is4k: false,
        ...over,
    };
}

function pending(items: unknown[]) {
    listPending.mockResolvedValue({ ok: true, items, truncated: false, titlesIncomplete: false });
}

beforeEach(() => {
    flags.on = true;
    adminIds.ids = ['admin-1', 'admin-2'];
    store.valkeyReady = true;
    store.claims.clear();
    store.rows.length = 0;
    store.published.length = 0;
    store.outcome = 'inserted';
    listPending.mockReset();
    pendingCount.mockReset();
});

describe('nav count gate', () => {
    it('is only given to a full admin with the flag on', async () => {
        pendingCount.mockResolvedValue({ count: 1, truncated: false });
        expect(await getAdminNavRequestCount(false)).toBeNull();
        flags.on = false;
        expect(await getAdminNavRequestCount(true)).toBeNull();
        expect(pendingCount).not.toHaveBeenCalled();
        flags.on = true;
        expect(await getAdminNavRequestCount(true)).toEqual({ count: 1, truncated: false });
    });
});

describe('notifyAdminsOfNewRequests', () => {
    it('gives each full admin one in-app notice for a new request', async () => {
        pending([item(5)]);
        const result = await run();
        expect(result).toMatchObject({ status: 'ok', fresh: 1, notified: 2 });
        expect(store.published.map((p) => p.userId).sort()).toEqual(['admin-1', 'admin-2']);
        const first = store.published[0];
        expect(first.kind).toBe('admin.broadcast');
        expect(first.skipPush).toBe(true);
        expect(first.skipWebhook).toBe(true);
        expect(first.data).toMatchObject({
            title: 'New request from Alice: Title 5',
            coalesceKey: 'arr-request:5',
            broadcastId: 'arr-request:5',
            arrRequestId: 5,
            arrRequester: 'Alice',
            arrTitle: 'Title 5',
        });
        expect(String(first.data.linkUrl)).toMatch(/\/admin\/requests$/);
    });

    it('never sends a second notice for the same request', async () => {
        pending([item(5)]);
        await run();
        await notifyAdminsOfNewRequests({ now: NOW + 3 * 60_000 });
        expect(store.published).toHaveLength(2);
    });

    it('does not repeat after an admin cleared their inbox (the claim outlives the row)', async () => {
        pending([item(5)]);
        await run();
        store.rows.length = 0;
        expect((await run()).notified).toBe(0);
        expect(store.published).toHaveLength(2);
    });

    it('does not repeat when the claim is gone but the row remains', async () => {
        pending([item(5)]);
        await run();
        store.claims.clear();
        await run();
        expect(store.published).toHaveLength(2);
    });

    it('never announces a request Seerr marks failed', async () => {
        pending([item(7, { status: 'failed' }), item(8)]);
        const result = await run();
        expect(result).toMatchObject({ status: 'ok', fresh: 1, notified: 2 });
        expect(store.published.map((p) => p.data.arrRequestId)).toEqual([8, 8]);
    });

    it('announces a later request on its own', async () => {
        pending([item(5)]);
        await run();
        pending([item(5), item(6)]);
        expect((await run()).notified).toBe(2);
        expect(store.published.filter((p) => p.data.coalesceKey === 'arr-request:6')).toHaveLength(2);
    });

    it('the per-run cap counts new announcements, so earlier-announced requests cannot crowd out later ones', async () => {
        const all = Array.from({ length: MAX_ANNOUNCED_PER_RUN + 5 }, (_, i) => item(i + 1));
        // The 25 oldest were announced on an earlier run.
        for (const it of all.slice(0, MAX_ANNOUNCED_PER_RUN)) {
            for (const userId of adminIds.ids) {
                store.claims.add(`v1:arr-request-notice:${it.id}:${userId}`);
            }
        }
        pending(all);
        const result = await run();
        expect(result.notified).toBe(5 * 2);
        const ids = new Set(store.published.map((p) => p.data.arrRequestId));
        expect([...ids].sort((a, b) => Number(a) - Number(b))).toEqual([26, 27, 28, 29, 30]);
    });

    it('announces oldest first and stops at the cap, leaving the rest for the next run', async () => {
        const all = Array.from({ length: MAX_ANNOUNCED_PER_RUN + 3 }, (_, i) => item(i + 1));
        pending([...all].reverse());
        await run();
        const ids = new Set(store.published.map((p) => p.data.arrRequestId));
        expect(ids.size).toBe(MAX_ANNOUNCED_PER_RUN);
        expect(ids.has(1)).toBe(true);
        expect(ids.has(MAX_ANNOUNCED_PER_RUN + 3)).toBe(false);
        await run();
        expect(new Set(store.published.map((p) => p.data.arrRequestId)).size).toBe(
            MAX_ANNOUNCED_PER_RUN + 3,
        );
    });

    it('skips requests older than a day so enabling the flag does not flood admins', async () => {
        pending([item(1, { requestedAt: '2026-12-10T08:00:00.000Z' }), item(2, { requestedAt: '' })]);
        const result = await run();
        expect(result).toMatchObject({ status: 'ok', fresh: 0, notified: 0 });
        expect(store.published).toHaveLength(0);
    });

    it('stores requester and title cleaned and shortened', async () => {
        const rlo = String.fromCharCode(0x202e);
        const nul = String.fromCharCode(0);
        const zwsp = String.fromCharCode(0x200b);
        pending([
            item(8, {
                requestedBy: `${rlo}evil${nul} name ${'x'.repeat(200)}`,
                title: `Line\nbreak${zwsp} ${'y'.repeat(300)}`,
            }),
        ]);
        await run();
        const d = store.published[0].data;
        const requester = String(d.arrRequester);
        const title = String(d.arrTitle);
        expect(requester.includes(rlo) || requester.includes(nul)).toBe(false);
        expect(Array.from(requester).length).toBeLessThanOrEqual(80);
        expect(title.includes('\n') || title.includes(zwsp)).toBe(false);
        expect(Array.from(title).length).toBeLessThanOrEqual(120);
    });

    it('falls back to neutral words when the requester or title is unknown', async () => {
        pending([item(7, { requestedBy: '', title: null })]);
        await run();
        expect(store.published[0].data.title).toBe('New request from someone: a title');
    });

    it('notifies nobody when there is no full admin (moderators are not listed)', async () => {
        adminIds.ids = [];
        pending([item(5)]);
        expect((await run()).notified).toBe(0);
        expect(store.published).toHaveLength(0);
    });

    it('does nothing and never asks Seerr with the flag off', async () => {
        flags.on = false;
        expect((await run()).status).toBe('disabled');
        expect(listPending).not.toHaveBeenCalled();
        expect(store.published).toHaveLength(0);
    });

    it('reports an unreachable Seerr as unavailable without notifying', async () => {
        listPending.mockResolvedValue({ ok: false, reason: 'unavailable' });
        expect((await run()).status).toBe('unavailable');
        expect(store.published).toHaveLength(0);
    });

    it('stops early when the run is aborted', async () => {
        pending([item(5)]);
        const controller = new AbortController();
        controller.abort();
        expect((await run({ signal: controller.signal })).status).toBe('aborted');
        expect(store.published).toHaveLength(0);
    });
});

describe('Valkey unavailable', () => {
    it('still notifies, relying on the database probe, and never twice', async () => {
        store.valkeyReady = false;
        pending([item(5)]);
        expect((await run()).notified).toBe(2);
        expect((await run()).notified).toBe(0);
        expect(store.claims.size).toBe(0);
    });
});

describe('claim after delivery', () => {
    it("keeps the claim on 'failed' (the live frame went out, a retry would toast again)", async () => {
        store.outcome = 'failed';
        pending([item(5)]);
        await run();
        const published = store.published.length;
        await run();
        expect(store.published).toHaveLength(published);
        expect(store.claims.size).toBe(2);
    });

    it("keeps the claim on 'conflict'", async () => {
        store.outcome = 'conflict';
        pending([item(5)]);
        await run();
        expect(store.claims.size).toBe(2);
    });

    it("releases the claim on 'not-applicable' so the next run retries", async () => {
        store.outcome = 'not-applicable';
        pending([item(5)]);
        await run();
        expect(store.claims.size).toBe(0);
        store.outcome = 'inserted';
        expect((await run()).notified).toBe(2);
    });

    it('releases the claim when delivery throws, and carries on with the next admin', async () => {
        store.outcome = new Error('boom');
        pending([item(5)]);
        const result = await run();
        expect(result.status).toBe('ok');
        expect(store.claims.size).toBe(0);
        store.outcome = 'inserted';
        expect((await run()).notified).toBe(2);
    });
});

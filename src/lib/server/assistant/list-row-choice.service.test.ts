// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Invented ids and titles only. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';
import type { SearchAccessContext } from '$lib/server/utils/search-access-context.js';

const store = new Map<string, unknown>();
const cacheSet = vi.fn(async (key: string, value: unknown, _ttl: number, _user: string) => {
    store.set(key, value);
});
const cacheGet = vi.fn(async (key: string, _user: string) => store.get(key) ?? null);
const loadChoiceTiles = vi.fn();

vi.mock('$lib/server/cache', () => ({
    CACHE_NAMESPACES: { assistantHomeChips: 'ns' },
    cacheManager: { for: () => ({ get: cacheGet, set: cacheSet }) },
}));
vi.mock('$lib/server/utils/search-access-context.js', () => ({
    scopedCacheKey: (prefix: string, ctx: { username: string }, extras: string[] = []) =>
        `${[prefix, ...extras].join(':')}|${ctx.username}`,
}));
vi.mock('./curated-list-row.js', () => ({
    loadChoiceTiles: (...a: unknown[]) => loadChoiceTiles(...a),
}));

import { getListRowChoice } from './list-row-choice.service.js';
import { assistantTestUser } from './assistant-tools/test-context.js';

const sql = {} as postgres.Sql;
const accessCtx = { username: 'alice' } as SearchAccessContext;
const user = assistantTestUser({ hasRequestPermission: true });
const found = {
    name: 'Harbour Plus',
    tiles: [{ kind: 'list', movie: { title: 'Glass Orchard' } }],
};

beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
    loadChoiceTiles.mockResolvedValue(found);
});

describe('getListRowChoice', () => {
    it('reads the pill with the caller, the access context and the day, and caches it 15 minutes', async () => {
        const row = await getListRowChoice({
            sql,
            user,
            accessCtx,
            groupId: 'harbour',
            day: '2026-12-19',
        });
        expect(row).toEqual({ id: 'harbour', ...found });
        const [args, id] = loadChoiceTiles.mock.calls[0];
        expect(args).toMatchObject({ sql, user, accessCtx, day: '2026-12-19' });
        expect(typeof args.seed).toBe('number');
        expect(id).toBe('harbour');
        const [key, , ttl, owner] = cacheSet.mock.calls[0];
        expect(ttl).toBe(15 * 60 * 1000);
        expect(owner).toBe(String(user.userId));
        // Scoped like the chips: the access scope and the request permission are in the key.
        expect(key).toContain(':req');
        expect(key).toContain('|alice');
        expect(key).toContain('v1:list-row:');
    });

    it('answers a second ask from the cache', async () => {
        const ask = () =>
            getListRowChoice({ sql, user, accessCtx, groupId: 'harbour', day: '2026-12-19' });
        await ask();
        await ask();
        expect(loadChoiceTiles).toHaveBeenCalledTimes(1);
    });

    it('keeps pills, days and request permission apart', async () => {
        const base = { sql, accessCtx, day: '2026-12-19' };
        await getListRowChoice({ ...base, user, groupId: 'harbour' });
        await getListRowChoice({ ...base, user, groupId: 'lantern' });
        await getListRowChoice({ ...base, user, groupId: 'harbour', day: '2026-12-20' });
        await getListRowChoice({
            ...base,
            user: assistantTestUser({ hasRequestPermission: false }),
            groupId: 'harbour',
        });
        expect(loadChoiceTiles).toHaveBeenCalledTimes(4);
    });

    it('does not cache an unknown id', async () => {
        loadChoiceTiles.mockResolvedValue('unknown');
        await expect(getListRowChoice({ sql, user, accessCtx, groupId: 'a|b:c' })).resolves.toBe(
            'unknown',
        );
        expect(cacheSet).not.toHaveBeenCalled();
    });

    it('lets a failing read through and works without a cache', async () => {
        cacheGet.mockRejectedValueOnce(new Error('cache down'));
        cacheSet.mockRejectedValueOnce(new Error('cache down'));
        await expect(
            getListRowChoice({ sql, user, accessCtx, groupId: 'harbour' }),
        ).resolves.toEqual({
            id: 'harbour',
            ...found,
        });
        loadChoiceTiles.mockRejectedValue(new Error('db down'));
        await expect(
            getListRowChoice({ sql, user, accessCtx, groupId: 'lantern' }),
        ).rejects.toThrow('db down');
    });
});

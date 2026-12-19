// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Invented ids and titles only. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = { flag: true, assistant: true };
const getDb = vi.hoisted(() => vi.fn());
const getListRowChoice = vi.fn();
const buildAccess = vi.fn();

vi.mock('$lib/server/config', () => ({
    config: {
        get FEATURE_HOME_ASSISTANT() {
            return state.flag;
        },
    },
    features: {
        get aiAssistant() {
            return state.assistant;
        },
    },
}));
vi.mock('$lib/server/database/connection.js', () => ({ getDb }));
vi.mock('$lib/server/utils/search-access-context.js', () => ({
    buildSearchAccessContext: (...a: unknown[]) => buildAccess(...a),
}));
vi.mock('$lib/server/assistant/list-row-choice.service.js', () => ({
    getListRowChoice: (...a: unknown[]) => getListRowChoice(...a),
}));

import { def } from './home-list-row.js';

const movie = {
    externalIds: { internal: 'id-1' },
    title: 'Glass Orchard',
    mediaType: 'series',
    overview: '',
    genres: [],
    isAvailable: true,
    canRequest: false,
    actionUrl: '/watch/id-1',
    actionType: 'watch',
};
const call = (groupId: string, user: Record<string, unknown> | null) =>
    def.handlers.GET!(
        { locals: { user }, params: { groupId } } as never,
        { surface: 'internal' } as never,
    );
const alice = { userId: 'u-1', username: 'alice', hasRequestPermission: true };

beforeEach(() => {
    state.flag = true;
    state.assistant = true;
    vi.clearAllMocks();
    getDb.mockReturnValue({});
    buildAccess.mockResolvedValue({ username: 'alice' });
    getListRowChoice.mockResolvedValue({
        id: 'harbour',
        name: 'Harbour Plus',
        tiles: [{ kind: 'list', movie, source: 'Harbour Plus' }],
    });
});

describe('GET assistant/home/list-row/{groupId}', () => {
    it('is a user endpoint', () => {
        expect(def.auth).toEqual({ kind: 'user' });
    });

    it('401 without a user', async () => {
        expect((await call('harbour', null)).status).toBe(401);
        expect(getListRowChoice).not.toHaveBeenCalled();
    });

    it('403 for an age-restricted profile, before anything is read', async () => {
        const res = await call('harbour', { ...alice, isAgeRestricted: true, maxAgeRating: 12 });
        expect(res.status).toBe(403);
        expect(getListRowChoice).not.toHaveBeenCalled();
        expect(buildAccess).not.toHaveBeenCalled();
    });

    it('404 when the box is off', async () => {
        state.flag = false;
        expect((await call('harbour', alice)).status).toBe(404);
    });

    it('404 for an unknown group id', async () => {
        getListRowChoice.mockResolvedValue('unknown');
        expect((await call('nope', alice)).status).toBe(404);
    });

    it('answers id, name and tiles, passing the caller and the access context through', async () => {
        const res = await call('harbour', alice);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toMatchObject({ id: 'harbour', name: 'Harbour Plus' });
        expect(body.tiles).toHaveLength(1);
        expect(body.tiles[0].source).toBe('Harbour Plus');
        const arg = getListRowChoice.mock.calls[0][0];
        expect(arg.user).toBe(alice);
        expect(arg.accessCtx).toEqual({ username: 'alice' });
        expect(arg.groupId).toBe('harbour');
        expect(buildAccess).toHaveBeenCalledWith(expect.anything(), alice);
    });

    it('passes the mixed id through', async () => {
        await call('mixed', alice);
        expect(getListRowChoice.mock.calls[0][0].groupId).toBe('mixed');
    });

    it('503 when the read fails or the database is missing', async () => {
        getListRowChoice.mockRejectedValue(new Error('db down'));
        expect((await call('harbour', alice)).status).toBe(503);
        getDb.mockReturnValue(null);
        expect((await call('harbour', alice)).status).toBe(503);
    });
});

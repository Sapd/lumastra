// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * GET /api/admin/arr-title: full admins only, and only while
 * FEATURE_ARR_ADMIN_TOOLS is on. A moderator or ordinary user gets 403 before
 * the flag or any upstream service is consulted.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { toUserId } from '$lib/shared/user-id.js';

const flag = vi.hoisted(() => ({ on: true }));
const loadArrTitleInfo = vi.hoisted(() => vi.fn());

vi.mock('$lib/server/config.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('$lib/server/config.js')>();
    const config = new Proxy(actual.config, {
        get(target, prop, receiver) {
            if (prop === 'FEATURE_ARR_ADMIN_TOOLS') return flag.on;
            return Reflect.get(target, prop, receiver);
        },
    });
    return { ...actual, config };
});
vi.mock('$lib/server/services/arr-admin-title.service.js', () => ({ loadArrTitleInfo }));

const { buildPrincipal } = await import('$lib/server/api/principal.js');
const { mount } = await import('$lib/server/api/mount.js');
const { def } = await import('./arr-title.js');

const USER_ID = toUserId('00000000-0000-0000-0000-0000000000a1');

function principal(kind: 'admin' | 'moderator' | 'user') {
    return buildPrincipal({
        kind: 'session',
        userId: USER_ID,
        username: kind,
        userGroups: kind === 'admin' ? ['admins'] : kind === 'moderator' ? ['moderators'] : [],
        sessionIsAdmin: kind === 'admin',
    });
}

function event(kind: 'admin' | 'moderator' | 'user', query = 'mediaType=movie&tmdb=603') {
    const url = new URL(`http://localhost/api/admin/arr-title?${query}`);
    return {
        request: new Request(url, { method: 'GET' }),
        url,
        params: {},
        locals: {
            principal: principal(kind),
            user: { userId: USER_ID, username: kind, isModerator: kind === 'moderator' },
        },
        cookies: { get: () => undefined },
    } as unknown as RequestEvent;
}

const { GET } = mount(def, { surface: 'internal' });

const info = {
    links: { sonarr: null, radarr: 'https://radarr.example.com/movie/603', seerr: null },
    service: 'radarr',
    status: 'ok',
    state: {
        service: 'radarr',
        monitored: true,
        qualityProfile: 'HD-1080p',
        hasFile: false,
        episodeFileCount: null,
        episodeCount: null,
        progressPercent: 42,
        progressUnavailable: false,
    },
};

beforeEach(() => {
    flag.on = true;
    loadArrTitleInfo.mockReset();
    loadArrTitleInfo.mockResolvedValue(info);
});

describe('GET /api/admin/arr-title', () => {
    it('declares the admin auth kind on the internal surface', () => {
        expect(def.auth).toEqual({ kind: 'admin' });
        expect(def.visibility).toBe('internal');
    });

    it.each(['moderator', 'user'] as const)('403s a %s without touching the services', async (kind) => {
        const res = await GET!(event(kind));
        expect(res.status).toBe(403);
        expect(loadArrTitleInfo).not.toHaveBeenCalled();
    });

    it('404s an admin while the flag is off', async () => {
        flag.on = false;
        const res = await GET!(event('admin'));
        expect(res.status).toBe(404);
        expect(loadArrTitleInfo).not.toHaveBeenCalled();
    });

    it('returns links and state to an admin with the flag on', async () => {
        const res = await GET!(event('admin', 'mediaType=tv&tmdb=1396&tvdb=81189'));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(info);
        expect(loadArrTitleInfo).toHaveBeenCalledWith({
            mediaType: 'tv',
            tmdbId: 1396,
            tvdbId: 81189,
        });
    });

    it('sends the answer with Cache-Control private, no-store', async () => {
        const res = await GET!(event('admin'));
        expect(res.headers.get('cache-control')).toBe('private, no-store');
    });

    it('turns an invalid service answer into a neutral unreachable result, not a 500', async () => {
        loadArrTitleInfo.mockResolvedValue({ links: 'nope', secret: 'internal detail' });
        const res = await GET!(event('admin', 'mediaType=tv&tmdb=1396'));
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({
            links: { sonarr: null, radarr: null, seerr: null },
            service: 'sonarr',
            status: 'unreachable',
            state: null,
        });
        expect(JSON.stringify(body)).not.toContain('internal detail');
    });

    it.each(['tmdb=2147483648', 'tmdb=0', 'tmdb=603&tvdb=2147483648', 'tmdb=603&tvdb=-1'])(
        'rejects out-of-range ids (%s)',
        async (ids) => {
            const res = await GET!(event('admin', `mediaType=movie&${ids}`));
            expect(res.status).toBe(422);
            expect(loadArrTitleInfo).not.toHaveBeenCalled();
        },
    );

    it('accepts the largest 32-bit id', async () => {
        const res = await GET!(event('admin', 'mediaType=movie&tmdb=2147483647'));
        expect(res.status).toBe(200);
    });

    it('rejects a malformed query', async () => {
        const res = await GET!(event('admin', 'mediaType=episode&tmdb=abc'));
        expect(res.status).toBe(422);
    });
});

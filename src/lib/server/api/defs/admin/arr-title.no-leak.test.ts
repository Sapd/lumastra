// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The arr-title answer is built from upstream payloads and settings that hold
 * secrets. Whatever those contain, the JSON an admin's browser receives must
 * carry neither an API key nor an internal service URL.
 */

import { describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { toUserId } from '$lib/shared/user-id.js';

const SECRETS = {
    SONARRURL: 'http://sonarr.internal.lan:8989',
    SONARRAPIKEY: 'sonarr-key-0123456789abcdef',
    RADARRURL: 'http://radarr.internal.lan:7878',
    RADARRAPIKEY: 'radarr-key-0123456789abcdef',
    SEERRURL: 'http://seerr.internal.lan:5055',
    SEERRAPIKEY: 'seerr-key-0123456789abcdef',
};

vi.mock('$lib/server/config.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('$lib/server/config.js')>();
    const overrides: Record<string, unknown> = {
        ...SECRETS,
        FEATURE_ARR_ADMIN_TOOLS: true,
        RADARR_EXTERNAL_URL: 'https://radarr.public.test',
        SONARR_EXTERNAL_URL: 'https://sonarr.public.test',
        PUBLIC_REQUESTURL: 'https://seerr.public.test',
    };
    const config = new Proxy(actual.config, {
        get(target, prop, receiver) {
            if (typeof prop === 'string' && prop in overrides) return overrides[prop];
            return Reflect.get(target, prop, receiver);
        },
    });
    return { ...actual, config };
});

const leakyMovie = {
    id: 7,
    tmdbId: 603,
    monitored: true,
    hasFile: true,
    qualityProfileId: 4,
    path: '/data/movies/Matrix',
    // upstream payloads can echo configuration back
    apiKey: SECRETS.RADARRAPIKEY,
    url: SECRETS.RADARRURL,
};
vi.mock('$lib/server/sonarr.js', () => ({
    radarrClient: {
        isConfigured: () => true,
        getOrThrow: async (path: string) => {
            if (path === '/api/v3/movie') return [leakyMovie];
            if (path === '/api/v3/qualityprofile') return [{ id: 4, name: 'HD-1080p' }];
            return { records: [{ movieId: 7, size: 10, sizeleft: 5, downloadUrl: SECRETS.RADARRURL }] };
        },
    },
    sonarrClient: { isConfigured: () => true, getOrThrow: async () => [] },
}));
vi.mock('$lib/server/jellyseerr.js', () => ({
    jellyseerrClient: { isConfigured: () => true, getMediaByTmdbId: async () => null },
}));

const { buildPrincipal } = await import('$lib/server/api/principal.js');
const { mount } = await import('$lib/server/api/mount.js');
const { def } = await import('./arr-title.js');
const { GET } = mount(def, { surface: 'internal' });

describe('GET /api/admin/arr-title never leaks secrets or internal URLs', () => {
    it('the JSON body holds no API key and no internal base URL', async () => {
        const url = new URL('http://localhost/api/admin/arr-title?mediaType=movie&tmdb=603');
        const userId = toUserId('00000000-0000-0000-0000-0000000000a2');
        const event = {
            request: new Request(url),
            url,
            params: {},
            locals: {
                principal: buildPrincipal({
                    kind: 'session',
                    userId,
                    username: 'admin',
                    userGroups: ['admins'],
                    sessionIsAdmin: true,
                }),
                user: { userId, username: 'admin' },
            },
            cookies: { get: () => undefined },
        } as unknown as RequestEvent;

        const res = await GET!(event);
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(JSON.parse(text).status).toBe('ok');
        for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
        expect(text).not.toContain('internal.lan');
        expect(text).not.toContain('/data/movies');
        expect(text).toContain('https://radarr.public.test/movie/603');
    });
});

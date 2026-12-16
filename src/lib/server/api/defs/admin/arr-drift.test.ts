// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * GET /api/admin/arr-drift: full admins only, and only while
 * FEATURE_ARR_ADMIN_TOOLS is on. A moderator or ordinary user gets 403 before
 * the flag or any upstream service is consulted.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { toUserId } from '$lib/shared/user-id.js';

const flag = vi.hoisted(() => ({ on: true }));
const loadArrDriftReport = vi.hoisted(() => vi.fn());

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
vi.mock('$lib/server/services/arr-admin-drift.service.js', () => ({ loadArrDriftReport }));

const { buildPrincipal } = await import('$lib/server/api/principal.js');
const { mount } = await import('$lib/server/api/mount.js');
const { def } = await import('./arr-drift.js');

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

function patPrincipal(scopes: string[]) {
    return buildPrincipal({
        kind: 'pat',
        userId: USER_ID,
        username: 'token-owner',
        userGroups: ['admins'],
        tokenScopes: scopes,
        ownerIsAdmin: true,
    });
}

function event(kind: 'admin' | 'moderator' | 'user' | 'scoped-pat', query = '') {
    const url = new URL(`http://localhost/api/admin/arr-drift${query}`);
    return {
        request: new Request(url, { method: 'GET' }),
        url,
        params: {},
        locals: {
            principal: kind === 'scoped-pat' ? patPrincipal(['read']) : principal(kind),
            user: { userId: USER_ID, username: kind, isModerator: kind === 'moderator' },
        },
        cookies: { get: () => undefined },
    } as unknown as RequestEvent;
}

const { GET } = mount(def, { surface: 'internal' });

const emptyService = (service: 'radarr' | 'sonarr') => ({
    service,
    status: 'ok',
    total: 0,
    skipped: 0,
    missingInLumastra: [],
    missingInArr: [],
    missingInLumastraCount: 0,
    missingInArrCount: 0,
});
const report = {
    generatedAt: '2026-12-16T10:00:00.000Z',
    radarr: emptyService('radarr'),
    sonarr: { ...emptyService('sonarr'), status: 'rejected_key' },
};

beforeEach(() => {
    flag.on = true;
    loadArrDriftReport.mockReset();
    loadArrDriftReport.mockResolvedValue(report);
});

describe('GET /api/admin/arr-drift', () => {
    it.each(['moderator', 'user', 'scoped-pat'] as const)(
        'answers 403 to a %s without touching the report',
        async (kind) => {
            const res = await GET!(event(kind));
            expect(res.status).toBe(403);
            expect(loadArrDriftReport).not.toHaveBeenCalled();
        },
    );

    it('answers 404 to an admin while the flag is off', async () => {
        flag.on = false;
        const res = await GET!(event('admin'));
        expect(res.status).toBe(404);
        expect(loadArrDriftReport).not.toHaveBeenCalled();
    });

    it('returns the report with a private, no-store cache header', async () => {
        const res = await GET!(event('admin'));
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('private, no-store');
        const body = await res.json();
        expect(body.sonarr.status).toBe('rejected_key');
        expect(body.radarr.status).toBe('ok');
    });

    it('answers a generic 500 (no detail) when the report cannot be built', async () => {
        loadArrDriftReport.mockRejectedValue(new Error('secret internal detail'));
        const res = await GET!(event('admin'));
        expect(res.status).toBe(500);
        expect(JSON.stringify(await res.json())).not.toContain('secret internal detail');
    });

    it('passes refresh=1 on as a forced recompute and nothing else', async () => {
        await GET!(event('admin'));
        expect(loadArrDriftReport).toHaveBeenLastCalledWith({ force: false });
        await GET!(event('admin', '?refresh=1'));
        expect(loadArrDriftReport).toHaveBeenLastCalledWith({ force: true });
    });

    it('rejects an unknown refresh value', async () => {
        const res = await GET!(event('admin', '?refresh=yes'));
        expect(res.status).toBe(422);
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * GET /api/admin/language-report: full admins only, and only while
 * FEATURE_ARR_ADMIN_TOOLS is on. A moderator or ordinary user gets 403 before
 * the flag or any upstream service is consulted.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { toUserId } from '$lib/shared/user-id.js';

const flag = vi.hoisted(() => ({ on: true }));
const loadLanguageReport = vi.hoisted(() => vi.fn());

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
vi.mock('$lib/server/services/arr-admin-language-report.service.js', () => ({ loadLanguageReport }));

const { buildPrincipal } = await import('$lib/server/api/principal.js');
const { mount } = await import('$lib/server/api/mount.js');
const { def } = await import('./language-report.js');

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
    const url = new URL(`http://localhost/api/admin/language-report${query}`);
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

const report = {
    generatedAt: '2026-12-16T10:00:00.000Z',
    total: 1,
    offset: 0,
    limit: 50,
    titlesChecked: 3,
    titlesNotCheckedYet: 1,
    titlesOriginalUnknown: 0,
    rows: [
        {
            titleId: '00000000-0000-0000-0000-0000000000b1',
            mediaType: 'movie',
            title: 'Example Film',
            year: 2001,
            tmdbId: 101,
            audio: {
                wanted: ['de'],
                fromWish: false,
                status: 'missing',
                missing: [{ language: 'de', units: null, episodes: [] }],
                totalUnits: 1,
                uncheckedUnits: 0,
                uncheckedReasons: [],
                originalUnknown: false,
            },
            subtitles: null,
            missingPreferred: true,
            serviceLink: null,
        },
    ],
};

beforeEach(() => {
    flag.on = true;
    loadLanguageReport.mockReset();
    loadLanguageReport.mockResolvedValue(report);
});

describe('GET /api/admin/language-report', () => {
    it.each(['moderator', 'user', 'scoped-pat'] as const)(
        'answers 403 to a %s without touching the report',
        async (kind) => {
            const res = await GET!(event(kind));
            expect(res.status).toBe(403);
            expect(loadLanguageReport).not.toHaveBeenCalled();
        },
    );

    it('answers 404 to an admin while the flag is off', async () => {
        flag.on = false;
        const res = await GET!(event('admin'));
        expect(res.status).toBe(404);
        expect(loadLanguageReport).not.toHaveBeenCalled();
    });

    it('returns the report with a private, no-store cache header', async () => {
        const res = await GET!(event('admin'));
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('private, no-store');
        const body = await res.json();
        expect(body.rows[0].title).toBe('Example Film');
        expect(body.total).toBe(1);
    });

    it('answers a generic 500 (no detail) when the report cannot be built', async () => {
        loadLanguageReport.mockRejectedValue(new Error('secret internal detail'));
        const res = await GET!(event('admin'));
        expect(res.status).toBe(500);
        expect(JSON.stringify(await res.json())).not.toContain('secret internal detail');
    });

    it('passes the filters on, with defaults', async () => {
        await GET!(event('admin'));
        expect(loadLanguageReport).toHaveBeenLastCalledWith({
            kind: 'both',
            type: 'all',
            offset: 0,
            limit: 50,
            force: false,
        });
        await GET!(event('admin', '?kind=audio&type=tv&offset=50&limit=10&refresh=1'));
        expect(loadLanguageReport).toHaveBeenLastCalledWith({
            kind: 'audio',
            type: 'tv',
            offset: 50,
            limit: 10,
            force: true,
        });
        await GET!(event('admin', '?kind=unchecked'));
        expect(loadLanguageReport).toHaveBeenLastCalledWith(
            expect.objectContaining({ kind: 'unchecked' }),
        );
    });

    it.each(['?kind=none', '?type=series', '?limit=1000', '?offset=-1', '?refresh=yes'])(
        'rejects %s',
        async (query) => {
            const res = await GET!(event('admin', query));
            expect(res.status).toBe(422);
            expect(loadLanguageReport).not.toHaveBeenCalled();
        },
    );
});

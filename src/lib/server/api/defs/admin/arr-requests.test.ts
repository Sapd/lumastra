// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * GET /api/admin/arr-requests and POST /api/admin/arr-requests/{id}/approve|decline:
 * full admins only, and only while FEATURE_ARR_ADMIN_TOOLS is on. A moderator or
 * ordinary user gets 403 before the flag or Seerr is consulted.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { toUserId } from '$lib/shared/user-id.js';

const flag = vi.hoisted(() => ({ on: true }));
const listPendingRequests = vi.hoisted(() => vi.fn());
const decideRequest = vi.hoisted(() => vi.fn());
const auditLog = vi.hoisted(() => vi.fn());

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
vi.mock('$lib/server/utils/audit-log.js', () => ({
    auditLog,
    auditActor: (e: { locals: { principal?: { username: string } } }) => ({
        username: e.locals.principal ? 'admin' : null,
        kind: 'session',
    }),
}));
vi.mock('$lib/server/services/arr-admin-requests.service.js', () => ({
    listPendingRequests,
    decideRequest,
}));

const { buildPrincipal } = await import('$lib/server/api/principal.js');
const { mount } = await import('$lib/server/api/mount.js');
const { def } = await import('./arr-requests.js');
const { approveDef, declineDef } = await import('./arr-request-decision.js');

const USER_ID = toUserId('00000000-0000-0000-0000-0000000000a1');
type Kind = 'admin' | 'moderator' | 'user';

function principal(kind: Kind) {
    return buildPrincipal({
        kind: 'session',
        userId: USER_ID,
        username: kind,
        userGroups: kind === 'admin' ? ['admins'] : kind === 'moderator' ? ['moderators'] : [],
        sessionIsAdmin: kind === 'admin',
    });
}

function event(kind: Kind, method: 'GET' | 'POST', path: string, id?: string) {
    const url = new URL(`http://localhost${path}`);
    return {
        request: new Request(url, {
            method,
            headers: method === 'POST' ? { 'content-type': 'application/json' } : {},
            body: method === 'POST' ? '{}' : undefined,
        }),
        url,
        params: id === undefined ? {} : { id },
        locals: {
            principal: principal(kind),
            user: { userId: USER_ID, username: kind, isModerator: kind === 'moderator' },
        },
        cookies: { get: () => undefined },
    } as unknown as RequestEvent;
}

const list = mount(def, { surface: 'internal' }).GET!;
const approve = mount(approveDef, { surface: 'internal' }).POST!;
const decline = mount(declineDef, { surface: 'internal' }).POST!;

const item = {
    id: 12,
    mediaType: 'tv' as const,
    title: 'Example Show',
    year: 2024,
    posterUrl: '/api/image/tmdb:1396:tv/poster',
    seasons: [1, 2],
    requestedBy: 'alice',
    requestedAt: '2026-12-01T10:00:00.000Z',
    is4k: false,
};

beforeEach(() => {
    flag.on = true;
    listPendingRequests.mockReset();
    decideRequest.mockReset();
    auditLog.mockReset();
    listPendingRequests.mockResolvedValue({
        ok: true,
        items: [item],
        truncated: false,
        titlesIncomplete: false,
    });
    decideRequest.mockResolvedValue({ success: true });
});

describe('endpoint declarations', () => {
    it.each([def, approveDef, declineDef])('is admin-only on the internal surface', (d) => {
        expect(d.auth).toEqual({ kind: 'admin' });
        expect(d.visibility).toBe('internal');
    });

    it('mounts the decisions as POST only', () => {
        expect(Object.keys(approveDef.handlers)).toEqual(['POST']);
        expect(Object.keys(declineDef.handlers)).toEqual(['POST']);
        expect(Object.keys(def.handlers)).toEqual(['GET']);
    });
});

describe('GET /api/admin/arr-requests', () => {
    it.each(['moderator', 'user'] as const)('403s a %s without asking Seerr', async (kind) => {
        const res = await list(event(kind, 'GET', '/api/admin/arr-requests'));
        expect(res.status).toBe(403);
        expect(listPendingRequests).not.toHaveBeenCalled();
    });

    it('404s an admin while the flag is off', async () => {
        flag.on = false;
        const res = await list(event('admin', 'GET', '/api/admin/arr-requests'));
        expect(res.status).toBe(404);
        expect(listPendingRequests).not.toHaveBeenCalled();
    });

    it('returns the pending requests to an admin', async () => {
        const res = await list(event('admin', 'GET', '/api/admin/arr-requests'));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            items: [item],
            truncated: false,
            titlesIncomplete: false,
        });
    });

    it('503s when Seerr cannot be read', async () => {
        listPendingRequests.mockResolvedValue({ ok: false, reason: 'unavailable' });
        const res = await list(event('admin', 'GET', '/api/admin/arr-requests'));
        expect(res.status).toBe(503);
    });
});

describe.each([
    ['approve', approve, 'approved'],
    ['decline', decline, 'declined'],
] as const)('POST /api/admin/arr-requests/{id}/%s', (verb, handler, status) => {
    const path = (id: string) => `/api/admin/arr-requests/${id}/${verb}`;

    it.each(['moderator', 'user'] as const)('403s a %s before any Seerr call', async (kind) => {
        const res = await handler(event(kind, 'POST', path('12'), '12'));
        expect(res.status).toBe(403);
        expect(decideRequest).not.toHaveBeenCalled();
    });

    it('404s an admin while the flag is off', async () => {
        flag.on = false;
        const res = await handler(event('admin', 'POST', path('12'), '12'));
        expect(res.status).toBe(404);
        expect(decideRequest).not.toHaveBeenCalled();
    });

    it(`calls the ${verb} decision for an admin`, async () => {
        const res = await handler(event('admin', 'POST', path('12'), '12'));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ id: 12, status });
        expect(decideRequest).toHaveBeenCalledExactlyOnceWith(12, verb);
    });

    it.each(['abc', '0', '-3', '1.5', '01', '1e3', '12345678901', ' 5'])('rejects the id %s with 422', async (id) => {
        const res = await handler(event('admin', 'POST', path(id), id));
        expect(res.status).toBe(422);
        expect(decideRequest).not.toHaveBeenCalled();
    });

    it('accepts the largest ten-digit id', async () => {
        const res = await handler(event('admin', 'POST', path('9999999999'), '9999999999'));
        expect(res.status).toBe(200);
        expect(decideRequest).toHaveBeenCalledWith(9999999999, verb);
    });

    it.each([
        ['not_found', 404, 'seerr_request_missing'],
        ['not_pending', 409, 'seerr_request_not_pending'],
        ['unauthorized', 502, 'seerr_key_rejected'],
        ['unavailable', 503, undefined],
        ['failed', 502, undefined],
    ] as const)('maps %s to %i with a distinguishing tag', async (reason, code, details) => {
        decideRequest.mockResolvedValue({ success: false, reason });
        const res = await handler(event('admin', 'POST', path('12'), '12'));
        expect(res.status).toBe(code);
        expect((await res.json()).details).toBe(details);
    });

    it('says the key was refused without any upstream detail', async () => {
        decideRequest.mockResolvedValue({ success: false, reason: 'unauthorized' });
        const res = await handler(event('admin', 'POST', path('12'), '12'));
        expect((await res.json()).error).toBe('Seerr rejected the configured API key');
    });

    it('audits the decision with the acting admin and auth method', async () => {
        const ev = event('admin', 'POST', path('12'), '12');
        (ev.locals as unknown as Record<string, unknown>).authMethod = 'session';
        await handler(ev);
        expect(auditLog).toHaveBeenCalledExactlyOnceWith(
            `seerr.request.${verb}`,
            'seerr-request:12',
            { username: 'admin', kind: 'session' },
            {
                requestId: 12,
                decision: verb,
                outcome: 'ok',
                userId: USER_ID,
                username: 'admin',
                authMethod: 'session',
            },
        );
    });

    it('audits a refused attempt with its outcome', async () => {
        decideRequest.mockResolvedValue({ success: false, reason: 'not_pending' });
        await handler(event('admin', 'POST', path('12'), '12'));
        expect(auditLog).toHaveBeenCalledWith(
            `seerr.request.${verb}`,
            'seerr-request:12',
            expect.anything(),
            expect.objectContaining({ outcome: 'not_pending' }),
        );
    });

    it.each(['moderator', 'user'] as const)('does not audit a refused %s', async (kind) => {
        await handler(event(kind, 'POST', path('12'), '12'));
        expect(auditLog).not.toHaveBeenCalled();
    });
});

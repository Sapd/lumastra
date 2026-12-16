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
const approveRequestWithOptions = vi.hoisted(() => vi.fn());
const loadRequestOptions = vi.hoisted(() => vi.fn());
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
    approveRequestWithOptions,
    loadRequestOptions,
}));

const { buildPrincipal } = await import('$lib/server/api/principal.js');
const { mount } = await import('$lib/server/api/mount.js');
const { def } = await import('./arr-requests.js');
const { approveDef, declineDef, retryDef } = await import('./arr-request-decision.js');
const { def: optionsDef } = await import('./arr-request-options.js');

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

function event(kind: Kind, method: 'GET' | 'POST', path: string, id?: string, body = '{}') {
    const url = new URL(`http://localhost${path}`);
    return {
        request: new Request(url, {
            method,
            headers: method === 'POST' ? { 'content-type': 'application/json' } : {},
            body: method === 'POST' ? body : undefined,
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
const retry = mount(retryDef, { surface: 'internal' }).POST!;
const options = mount(optionsDef, { surface: 'internal' }).GET!;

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
    status: 'pending' as const,
};

beforeEach(() => {
    flag.on = true;
    listPendingRequests.mockReset();
    decideRequest.mockReset();
    approveRequestWithOptions.mockReset();
    loadRequestOptions.mockReset();
    auditLog.mockReset();
    listPendingRequests.mockResolvedValue({
        ok: true,
        items: [item],
        truncatedPending: false,
        truncatedFailed: false,
        failedUnavailable: false,
        titlesIncomplete: false,
    });
    decideRequest.mockResolvedValue({ success: true });
});

describe('endpoint declarations', () => {
    it.each([def, approveDef, declineDef, retryDef, optionsDef])('is admin-only on the internal surface', (d) => {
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
            truncatedPending: false,
            truncatedFailed: false,
            failedUnavailable: false,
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
    ['retry', retry, 'retried'],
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
        ['not_failed', 409, 'seerr_request_not_failed'],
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

describe('POST /api/admin/arr-requests/{id}/approve with options', () => {
    const path = '/api/admin/arr-requests/12/approve';
    const body = JSON.stringify({ seasons: [1, 3], serverId: 2, profileId: 5, rootFolder: '/tv' });

    it('hands the chosen options to the options approve, not the plain one', async () => {
        approveRequestWithOptions.mockResolvedValue({ success: true });
        const res = await approve(event('admin', 'POST', path, '12', body));
        expect(res.status).toBe(200);
        expect(approveRequestWithOptions).toHaveBeenCalledExactlyOnceWith(12, {
            seasons: [1, 3],
            serverId: 2,
            profileId: 5,
            rootFolder: '/tv',
        });
        expect(decideRequest).not.toHaveBeenCalled();
    });

    it('audits the chosen options', async () => {
        approveRequestWithOptions.mockResolvedValue({ success: true });
        await approve(event('admin', 'POST', path, '12', body));
        expect(auditLog).toHaveBeenCalledWith(
            'seerr.request.approve',
            'seerr-request:12',
            expect.anything(),
            expect.objectContaining({
                options: { seasons: [1, 3], serverId: 2, profileId: 5, rootFolder: '/tv' },
                outcome: 'ok',
            }),
        );
    });

    it('answers 422 for an option Seerr does not offer, and audits the refusal', async () => {
        approveRequestWithOptions.mockResolvedValue({
            success: false,
            reason: 'invalid_option',
            field: 'profileId',
        });
        const res = await approve(event('admin', 'POST', path, '12', body));
        expect(res.status).toBe(422);
        expect(auditLog).toHaveBeenCalledWith(
            'seerr.request.approve',
            'seerr-request:12',
            expect.anything(),
            expect.objectContaining({ outcome: 'invalid_option' }),
        );
    });

    it.each(['moderator', 'user'] as const)('403s a %s before reading the options', async (kind) => {
        const res = await approve(event(kind, 'POST', path, '12', body));
        expect(res.status).toBe(403);
        expect(approveRequestWithOptions).not.toHaveBeenCalled();
    });

    it('404s while the flag is off', async () => {
        flag.on = false;
        const res = await approve(event('admin', 'POST', path, '12', body));
        expect(res.status).toBe(404);
        expect(approveRequestWithOptions).not.toHaveBeenCalled();
    });

    it('rejects a malformed option with 422 without calling Seerr', async () => {
        const res = await approve(event('admin', 'POST', path, '12', '{"serverId":"x"}'));
        expect(res.status).toBe(422);
        expect(approveRequestWithOptions).not.toHaveBeenCalled();
    });

    it('keeps an empty body a plain approve', async () => {
        await approve(event('admin', 'POST', path, '12', '{}'));
        expect(decideRequest).toHaveBeenCalledExactlyOnceWith(12, 'approve');
        expect(approveRequestWithOptions).not.toHaveBeenCalled();
    });
});

describe('POST /api/admin/arr-requests/{id}/retry', () => {
    it('is not audited as a decision other than retry', async () => {
        await retry(event('admin', 'POST', '/api/admin/arr-requests/12/retry', '12'));
        expect(auditLog.mock.calls[0][0]).toBe('seerr.request.retry');
    });
});

describe('GET /api/admin/arr-requests/{id}/options', () => {
    const path = '/api/admin/arr-requests/12/options';
    const offered = {
        id: 12,
        mediaType: 'movie',
        is4k: false,
        current: { serverId: 1, profileId: 2, rootFolder: '/m', seasons: [] },
        seasons: [],
        serversIncomplete: false,
        servers: [
            {
                id: 1,
                name: 'Main',
                isDefault: true,
                defaultProfileId: 2,
                defaultRootFolder: '/m',
                profiles: [{ id: 2, name: 'HD' }],
                rootFolders: ['/m'],
            },
        ],
    };

    it.each(['moderator', 'user'] as const)('403s a %s', async (kind) => {
        const res = await options(event(kind, 'GET', path, '12'));
        expect(res.status).toBe(403);
        expect(loadRequestOptions).not.toHaveBeenCalled();
    });

    it('404s while the flag is off', async () => {
        flag.on = false;
        const res = await options(event('admin', 'GET', path, '12'));
        expect(res.status).toBe(404);
    });

    it('returns what Seerr offers to an admin', async () => {
        loadRequestOptions.mockResolvedValue({ ok: true, options: offered, details: new Map() });
        const res = await options(event('admin', 'GET', path, '12'));
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject(offered);
    });

    it('keeps the language annotations of the profiles and the suggestion', async () => {
        const annotated = {
            ...offered,
            wishLanguage: 'de',
            servers: [
                {
                    ...offered.servers[0],
                    profiles: [
                        { id: 2, name: 'HD', language: 'en' },
                        { id: 3, name: 'HD DE', language: 'de' },
                    ],
                    suggestedProfileId: 3,
                    noProfileForWish: false,
                },
            ],
        };
        loadRequestOptions.mockResolvedValue({ ok: true, options: annotated, details: new Map() });
        const res = await options(event('admin', 'GET', path, '12'));
        expect(await res.json()).toEqual(annotated);
    });

    it('leaves the language fields out when the service sends none', async () => {
        loadRequestOptions.mockResolvedValue({ ok: true, options: offered, details: new Map() });
        const body = await (await options(event('admin', 'GET', path, '12'))).json();
        expect(body).not.toHaveProperty('wishLanguage');
        expect(body.servers[0]).not.toHaveProperty('suggestedProfileId');
        expect(body.servers[0].profiles[0]).not.toHaveProperty('language');
    });

    it.each([
        ['not_found', 404],
        ['not_pending', 409],
        ['unavailable', 503],
    ] as const)('maps %s to %i', async (reason, code) => {
        loadRequestOptions.mockResolvedValue({ ok: false, reason });
        const res = await options(event('admin', 'GET', path, '12'));
        expect(res.status).toBe(code);
    });
});

describe('approve: strict body, empty bodies, applied options and failures', () => {
    const path = '/api/admin/arr-requests/12/approve';

    it('rejects an unknown (misspelled) option instead of approving plainly', async () => {
        const res = await approve(event('admin', 'POST', path, '12', '{"serverID":3}'));
        expect(res.status).toBe(422);
        expect(decideRequest).not.toHaveBeenCalled();
        expect(approveRequestWithOptions).not.toHaveBeenCalled();
    });

    it.each([['', 'empty string'], ['{}', 'empty object']])('approves plainly for a %s body', async (body) => {
        const res = await approve(event('admin', 'POST', path, '12', body));
        expect(res.status).toBe(200);
        expect(decideRequest).toHaveBeenCalledExactlyOnceWith(12, 'approve');
    });

    it('audits what was actually applied', async () => {
        approveRequestWithOptions.mockResolvedValue({ success: true, applied: { profileId: 5 } });
        await approve(event('admin', 'POST', path, '12', '{"profileId":5,"serverId":1}'));
        expect(auditLog).toHaveBeenCalledWith(
            'seerr.request.approve',
            'seerr-request:12',
            expect.anything(),
            expect.objectContaining({
                options: { profileId: 5, serverId: 1 },
                applied: { profileId: 5 },
            }),
        );
    });

    it('audits a plain approve fallback as applied: null', async () => {
        approveRequestWithOptions.mockResolvedValue({ success: true, applied: null });
        await approve(event('admin', 'POST', path, '12', '{"profileId":5}'));
        expect(auditLog.mock.calls[0][3]).toMatchObject({ applied: null });
    });

    it('tells the page the options were saved when the approve after them failed', async () => {
        approveRequestWithOptions.mockResolvedValue({
            success: false,
            reason: 'unavailable',
            optionsApplied: true,
            applied: { profileId: 5 },
        });
        const res = await approve(event('admin', 'POST', path, '12', '{"profileId":5,"serverId":1}'));
        expect(res.status).toBe(503);
        expect((await res.json()).details).toBe('seerr_options_saved');
        expect(auditLog.mock.calls[0][3]).toMatchObject({ optionsApplied: true, outcome: 'unavailable' });
    });

    it('maps a request this page cannot edit to a tagged 409', async () => {
        approveRequestWithOptions.mockResolvedValue({ success: false, reason: 'unsupported' });
        const res = await approve(event('admin', 'POST', path, '12', '{"profileId":5}'));
        expect(res.status).toBe(409);
        expect((await res.json()).details).toBe('seerr_request_unsupported');
    });

    it('maps a refused change to 502 without the key tag', async () => {
        approveRequestWithOptions.mockResolvedValue({ success: false, reason: 'refused' });
        const res = await approve(event('admin', 'POST', path, '12', '{"profileId":5}'));
        expect(res.status).toBe(502);
        expect((await res.json()).details).toBeUndefined();
    });

    it('audits an attempt that threw, then fails with 500', async () => {
        decideRequest.mockRejectedValue(new Error('boom'));
        const res = await approve(event('admin', 'POST', path, '12', '{}'));
        expect(res.status).toBe(500);
        expect(auditLog).toHaveBeenCalledOnce();
        expect(auditLog.mock.calls[0][3]).toMatchObject({ outcome: 'error' });
    });

    it('audits a successful retry', async () => {
        decideRequest.mockResolvedValue({ success: true });
        await retry(event('admin', 'POST', '/api/admin/arr-requests/12/retry', '12'));
        expect(auditLog).toHaveBeenCalledWith(
            'seerr.request.retry',
            'seerr-request:12',
            expect.anything(),
            expect.objectContaining({ outcome: 'ok', decision: 'retry' }),
        );
    });
});

describe('GET options: unsupported and malformed answers', () => {
    const path = '/api/admin/arr-requests/12/options';
    it('maps unsupported to a tagged 409', async () => {
        loadRequestOptions.mockResolvedValue({ ok: false, reason: 'unsupported' });
        const res = await options(event('admin', 'GET', path, '12'));
        expect(res.status).toBe(409);
        expect((await res.json()).details).toBe('seerr_request_unsupported');
    });

    it('answers 503, not a bare 500, for a shape the schema refuses', async () => {
        loadRequestOptions.mockResolvedValue({ ok: true, options: { id: 12 }, details: new Map() });
        const res = await options(event('admin', 'GET', path, '12'));
        expect(res.status).toBe(503);
    });
});

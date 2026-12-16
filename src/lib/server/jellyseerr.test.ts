// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Unit tests for jellyseerr.ts `JellyseerrClient.makeRequest` — the C29
 * fix-plan finding.
 *
 * Jellyseerr is an admin-configured integration whose `X-Api-Key` travels
 * on every request (via `$lib/server/utils/fetch-utils.js` `fetchWithTimeout`).
 * `jellyseerrClient` is a module-level singleton built from `config.SEERRURL`
 * at import time, so each test re-mocks config with `vi.doMock` + reimports
 * the module fresh (`vi.resetModules()`) once the stub server's ephemeral
 * port is known.
 *
 * Uses two REAL local HTTP servers (different ports = different origins) so
 * a passing test proves the second server never receives a request.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

function startServer(handler: http.RequestListener): Promise<{
    server: http.Server;
    url: string;
    requestCount: () => number;
}> {
    let count = 0;
    const server = http.createServer((req, res) => {
        count++;
        handler(req, res);
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address() as AddressInfo;
            resolve({ server, url: `http://127.0.0.1:${port}`, requestCount: () => count });
        });
    });
}

function closeServer(server: http.Server): Promise<void> {
    return new Promise((resolve) => server.close(() => resolve()));
}

async function loadClient(baseUrl: string) {
    vi.resetModules();
    vi.doMock('$lib/server/config.js', async (importOriginal) => {
        const actual = await importOriginal<typeof import('$lib/server/config.js')>();
        return {
            ...actual,
            config: { ...actual.config, SEERRURL: baseUrl, SEERRAPIKEY: 'test-key' },
        };
    });
    const mod = await import('./jellyseerr.js');
    return mod.jellyseerrClient;
}

describe('jellyseerr.ts JellyseerrClient — redirect policy (C29)', () => {
    let stubA: Awaited<ReturnType<typeof startServer>>;
    let stubB: Awaited<ReturnType<typeof startServer>>;

    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(async () => {
        vi.doUnmock('$lib/server/config.js');
        if (stubA) await closeServer(stubA.server);
        if (stubB) await closeServer(stubB.server);
    });

    it('returns metadata and request state for seasons absent from the library', async () => {
        stubA = await startServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    id: 123,
                    name: 'Series',
                    seasons: [
                        { seasonNumber: 1, name: 'Season 1', episodeCount: 6 },
                        { seasonNumber: 2, name: 'Season 2', episodeCount: 8 },
                        { seasonNumber: 3, name: 'Season 3', episodeCount: 4 },
                    ],
                    mediaInfo: {
                        seasons: [
                            { seasonNumber: 1, status: 5 },
                            { seasonNumber: 2, status: 3 },
                        ],
                    },
                }),
            );
        });
        const client = await loadClient(stubA.url);
        const seasons = await client.getRequestSeasons(123);
        expect(seasons).toEqual([
            expect.objectContaining({
                seasonNumber: 1,
                episodeCount: 6,
                isAvailable: true,
                isPending: false,
            }),
            expect.objectContaining({ seasonNumber: 2, isAvailable: false, isPending: true }),
            expect.objectContaining({ seasonNumber: 3, isAvailable: false, isPending: false }),
        ]);
    });

    it('reads a quota without limit or days as unlimited', async () => {
        stubA = await startServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    movie: { used: 2, restricted: false },
                    tv: { limit: 5, days: 7, used: 1, restricted: false },
                }),
            );
        });
        const client = await loadClient(stubA.url);
        const quota = await client.getUserQuota(2);
        expect(quota).toEqual({
            movie: { limit: 0, days: 0, used: 2, remaining: Infinity, restricted: false },
            tv: { limit: 5, days: 7, used: 1, remaining: 4, restricted: false },
        });
    });

    it('reads a missing, empty or malformed quota as unlimited zeros', async () => {
        for (const body of [null, {}, { tv: { limit: 'x', used: -3, days: 'y' } }]) {
            stubA = await startServer((_req, res) => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(body));
            });
            const client = await loadClient(stubA.url);
            const zero = { limit: 0, days: 0, used: 0, remaining: Infinity, restricted: false };
            expect(await client.getUserQuota(2), JSON.stringify(body)).toEqual({
                movie: zero,
                tv: zero,
            });
            await closeServer(stubA.server);
        }
        stubA = await startServer((_req, res) => res.end('{}'));
    });

    it('reads every page of Seerr users, not only the first 100', async () => {
        const page = (from: number, n: number) =>
            Array.from({ length: n }, (_, i) => ({ id: from + i, username: `u${from + i}` }));
        stubA = await startServer((req, res) => {
            const skip = Number(new URL(req.url ?? '', 'http://x').searchParams.get('skip'));
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({ pageInfo: {}, results: skip === 0 ? page(1, 100) : page(101, 5) }),
            );
        });
        const client = await loadClient(stubA.url);
        const users = await client.getUsers();
        expect(users).toHaveLength(105);
        expect((await client.resolveUserLink('u104')).state).toBe('linked');
        expect(stubA.requestCount()).toBe(2);
    });

    it('follows a same-origin redirect', async () => {
        stubA = await startServer((req, res) => {
            if (req.url === '/api/v1/user?take=100&skip=0') {
                res.writeHead(302, { Location: '/api/v1/user?take=100&skip=0&moved=1' });
                res.end();
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ pageInfo: {}, results: [{ id: 1 }] }));
        });

        const client = await loadClient(stubA.url);
        const users = await client.getUsers();
        expect(users).toEqual([{ id: 1 }]);
    });

    it('refuses a cross-origin redirect, degrades gracefully, and stub B receives nothing', async () => {
        stubB = await startServer((_req, res) => {
            res.writeHead(200);
            res.end('should never be reached');
        });
        // Same loopback address, but a DIFFERENT hostname STRING than stubA
        // ("localhost" vs "127.0.0.1") — a real cross-host redirect target.
        // A same-HOST redirect may now change PORT (fix-plan ledger, Task 11
        // standing policy), so two stub servers differing only by port are
        // no longer a valid stand-in for "cross-origin".
        const stubBCrossHostUrl = stubB.url.replace('127.0.0.1', 'localhost');
        stubA = await startServer((_req, res) => {
            res.writeHead(302, { Location: `${stubBCrossHostUrl}/api/v1/user` });
            res.end();
        });

        const client = await loadClient(stubA.url);
        const users = await client.getUsers();
        expect(users).toEqual([]);
        expect(stubB.requestCount()).toBe(0);
    }, 10_000);
});

describe('jellyseerr.ts JellyseerrClient — /user listing cache', () => {
    let stub: Awaited<ReturnType<typeof startServer>>;

    afterEach(async () => {
        vi.doUnmock('$lib/server/config.js');
        if (stub) await closeServer(stub.server);
    });

    it('serves repeated and concurrent lookups from one upstream call', async () => {
        stub = await startServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ pageInfo: {}, results: [{ id: 7, username: 'Denis' }] }));
        });
        const client = await loadClient(stub.url);

        const [a, b] = await Promise.all([client.getUsers(), client.getUsers()]);
        const link = await client.resolveUserLink('denis');
        const byName = await client.getUserByUsername('denis');

        expect(a).toEqual([{ id: 7, username: 'Denis' }]);
        expect(b).toBe(a);
        expect(link.state).toBe('linked');
        expect(byName?.id).toBe(7);
        expect(stub.requestCount()).toBe(1);
    });

    it('does not remember a failed listing — the next call asks again', async () => {
        let fail = true;
        stub = await startServer((_req, res) => {
            if (fail) {
                res.writeHead(500);
                res.end('boom');
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ pageInfo: {}, results: [{ id: 1 }] }));
        });
        const client = await loadClient(stub.url);

        expect(await client.getUsers()).toEqual([]);
        fail = false;
        expect(await client.getUsers()).toEqual([{ id: 1 }]);
        expect(stub.requestCount()).toBe(2);
    });
});

describe('jellyseerr.ts JellyseerrClient — "not reachable" latch', () => {
    afterEach(() => {
        vi.doUnmock('$lib/server/config.js');
        vi.doUnmock('$lib/server/utils/fetch-utils.js');
        vi.restoreAllMocks();
    });

    it('asks Seerr again once the retry window lapses, instead of failing until a restart', async () => {
        let dnsDown = true;
        const fetchWithTimeout = vi.fn(async () => {
            if (dnsDown) {
                throw new Error('fetch failed', {
                    cause: Object.assign(new Error('getaddrinfo ENOTFOUND seerr'), {
                        code: 'ENOTFOUND',
                    }),
                });
            }
            return new Response(JSON.stringify({ pageInfo: {}, results: [{ id: 3 }] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        });
        vi.doMock('$lib/server/utils/fetch-utils.js', async (importOriginal) => ({
            ...(await importOriginal<typeof import('$lib/server/utils/fetch-utils.js')>()),
            fetchWithTimeout,
        }));
        let now = 1_000_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const client = await loadClient('http://seerr.example');

        expect(await client.getUsers()).toEqual([]);
        expect(client.isConfigured()).toBe(false);
        expect((await client.resolveUserLink('denis')).state).toBe('unavailable');
        expect(fetchWithTimeout).toHaveBeenCalledTimes(1);

        dnsDown = false;
        now += 61_000;
        expect(client.isConfigured()).toBe(true);
        expect(await client.getUsers()).toEqual([{ id: 3 }]);
        expect(fetchWithTimeout).toHaveBeenCalledTimes(2);
    });
});

describe('jellyseerr.ts JellyseerrClient — nothing left to request', () => {
    afterEach(() => {
        vi.doUnmock('$lib/server/config.js');
        vi.doUnmock('$lib/server/utils/fetch-utils.js');
        vi.restoreAllMocks();
    });

    async function clientAnswering(status: number, body: unknown) {
        const fetchWithTimeout = vi.fn(
            async () =>
                new Response(JSON.stringify(body), {
                    status,
                    headers: { 'Content-Type': 'application/json' },
                }),
        );
        vi.doMock('$lib/server/utils/fetch-utils.js', async (importOriginal) => ({
            ...(await importOriginal<typeof import('$lib/server/utils/fetch-utils.js')>()),
            fetchWithTimeout,
        }));
        return loadClient('http://seerr.example');
    }

    it('creates the request as the user (X-API-User), not as the API key admin', async () => {
        const client = await clientAnswering(201, { id: 9, status: 1 });
        const result = await client.createRequest(603, 'movie', 7);
        expect(result.success).toBe(true);
        const { fetchWithTimeout } = await import('$lib/server/utils/fetch-utils.js');
        const init = vi.mocked(fetchWithTimeout).mock.calls[0]?.[1];
        expect((init?.headers as Record<string, string>)['X-API-User']).toBe('7');
        // A body userId would make Seerr judge auto-approval by the admin's rights.
        expect(JSON.parse(String(init?.body))).toEqual({ mediaType: 'movie', mediaId: 603 });
    });

    it('never sends a non-numeric or non-positive Seerr user id (Seerr would read it as its admin)', async () => {
        const client = await clientAnswering(201, { id: 9, status: 1 });
        for (const id of [Number.NaN, 0, -1, 1.5]) {
            expect(await client.createRequest(603, 'movie', id)).toEqual({
                success: false,
                error: 'User not found in Jellyseerr',
            });
        }
        const { fetchWithTimeout } = await import('$lib/server/utils/fetch-utils.js');
        expect(vi.mocked(fetchWithTimeout)).not.toHaveBeenCalled();
    });

    it("reports Seerr's 403 as forbidden for this user, not as already requested", async () => {
        const client = await clientAnswering(403, { message: 'You do not have permission' });
        expect(await client.createRequest(603, 'movie', 7)).toEqual({
            success: false,
            forbidden: true,
            error: 'Not permitted by Seerr',
        });
    });

    it('sends X-API-User only on the request it creates, not on admin calls', async () => {
        const client = await clientAnswering(200, { movie: {}, tv: {} });
        await client.getUserQuota(7);
        const { fetchWithTimeout } = await import('$lib/server/utils/fetch-utils.js');
        const init = vi.mocked(fetchWithTimeout).mock.calls[0]?.[1];
        expect(init?.headers).not.toHaveProperty('X-API-User');
    });

    it("reports Seerr's 202 'No seasons available to request' as nothing to request, not a created request", async () => {
        const client = await clientAnswering(202, { message: 'No seasons available to request' });
        const result = await client.createRequest(4242, 'tv', 7, [1, 2]);
        expect(result.success).toBe(false);
        expect(result.nothingToRequest).toBe(true);
        expect(result.requestId).toBeUndefined();
    });

    it('still returns the request id when Seerr created one', async () => {
        const client = await clientAnswering(201, { id: 55, status: 1 });
        const result = await client.createRequest(4242, 'tv', 7, [3]);
        expect(result).toEqual({ success: true, requestId: 55 });
    });

    it('reports any other id-less 2xx as a failure, not as already requested', async () => {
        for (const [status, body] of [
            [202, { message: 'Something else entirely' }],
            [200, {}],
            [200, null],
        ] as const) {
            const client = await clientAnswering(status, body);
            const result = await client.createRequest(4242, 'tv', 7, [1]);
            expect(result.success).toBe(false);
            expect(result.nothingToRequest).toBeUndefined();
        }
    });

    it("reports Seerr's 409 for an already-requested movie as nothing to request", async () => {
        const client = await clientAnswering(409, {
            message: 'Request for this media already exists.',
        });
        const result = await client.createRequest(550, 'movie', 7);
        expect(result.success).toBe(false);
        expect(result.nothingToRequest).toBe(true);
    });

    it('does not offer seasons Seerr already tracks, and says why', async () => {
        const client = await clientAnswering(200, {
            seasons: [1, 2, 3, 4, 5, 6, 7].map((n) => ({
                seasonNumber: n,
                name: `Season ${n}`,
                episodeCount: 8,
            })),
            mediaInfo: {
                seasons: [
                    { seasonNumber: 1, status: 4 },
                    { seasonNumber: 2, status: 6 },
                    { seasonNumber: 3, status: 1 },
                    { seasonNumber: 4, status: 7 },
                    { seasonNumber: 6, status: 2 },
                    { seasonNumber: 7, status: 1 },
                ],
                requests: [
                    // Open request whose season status still reads UNKNOWN.
                    { id: 1, status: 1, seasons: [{ id: 1, seasonNumber: 7, status: 1 }] },
                    // Declined: does not block a new request.
                    { id: 2, status: 3, seasons: [{ id: 2, seasonNumber: 3, status: 1 }] },
                ],
            },
        });
        const seasons = await client.getRequestSeasons(4242);
        expect(seasons?.map((s) => [s.seasonNumber, s.isPending, s.trackedAs])).toEqual([
            [1, true, 'partly_available'],
            [2, true, 'blocklisted'],
            [3, false, undefined],
            [4, false, undefined],
            [5, false, undefined],
            [6, true, 'requested'],
            [7, true, 'requested'],
        ]);
    });

    it('does not count blocklisted or deleted seasons as requested in the status view', async () => {
        const client = await clientAnswering(200, {
            seasons: [],
            mediaInfo: {
                id: 1,
                status: 4,
                seasons: [
                    { id: 1, seasonNumber: 1, status: 6 },
                    { id: 2, seasonNumber: 2, status: 7 },
                    { id: 3, seasonNumber: 3, status: 3 },
                ],
            },
        });
        const statuses = await client.getSeasonRequestStatus(4242);
        expect(statuses.map((s) => [s.seasonNumber, s.isRequested])).toEqual([
            [1, false],
            [2, false],
            [3, true],
        ]);
    });
});

describe('jellyseerr.ts JellyseerrClient — approve, decline and pending review list', () => {
    let stub: Awaited<ReturnType<typeof startServer>>;
    let seen: Array<{ method?: string; url?: string; apiKey?: string | string[] }>;

    async function clientAnswering(status: number, body: unknown) {
        seen = [];
        stub = await startServer((req, res) => {
            seen.push({ method: req.method, url: req.url, apiKey: req.headers['x-api-key'] });
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(body));
        });
        return loadClient(stub.url);
    }

    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(async () => {
        vi.doUnmock('$lib/server/config.js');
        if (stub) await closeServer(stub.server);
    });

    it.each([
        ['approveRequest', 'approve'],
        ['declineRequest', 'decline'],
    ] as const)('%s POSTs /request/{id}/%s with the API key', async (method, verb) => {
        const client = await clientAnswering(200, { id: 42, status: 2 });
        await expect(client[method](42)).resolves.toEqual({ success: true });
        expect(seen).toEqual([
            { method: 'POST', url: `/api/v1/request/42/${verb}`, apiKey: 'test-key' },
        ]);
    });

    it.each([
        [404, 'not_found'],
        [409, 'not_pending'],
        [401, 'unauthorized'],
        [403, 'unauthorized'],
        [500, 'failed'],
    ] as const)('maps a Seerr %i answer to %s', async (status, reason) => {
        const client = await clientAnswering(status, { message: 'upstream detail' });
        await expect(client.approveRequest(7)).resolves.toEqual({ success: false, reason });
    });

    it('reports unavailable when Seerr cannot be reached', async () => {
        const client = await clientAnswering(200, {});
        await closeServer(stub.server);
        await expect(client.declineRequest(7)).resolves.toEqual({
            success: false,
            reason: 'unavailable',
        });
    });

    it('lists pending requests of all users, newest first', async () => {
        const client = await clientAnswering(200, {
            pageInfo: { pages: 1, pageSize: 100, results: 1, page: 1 },
            results: [{ id: 5, status: 1 }],
        });
        await expect(client.getPendingRequestsForReview()).resolves.toEqual({
            requests: [{ id: 5, status: 1 }],
            truncated: false,
        });
        expect(seen).toHaveLength(1);
        expect(seen[0].method).toBe('GET');
        const url = new URL(seen[0].url ?? '', 'http://x');
        expect(url.pathname).toBe('/api/v1/request');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            filter: 'pending',
            sort: 'added',
            take: '100',
        });
    });

    it('flags a list that Seerr holds more of than it returned', async () => {
        const client = await clientAnswering(200, {
            pageInfo: { pages: 3, pageSize: 100, results: 250, page: 1 },
            results: [{ id: 5, status: 1 }],
        });
        await expect(client.getPendingRequestsForReview()).resolves.toMatchObject({
            truncated: true,
        });
    });

    describe('when the POST answer cannot be trusted', () => {
        async function clientWith(postBody: string, requestStatus: number) {
            seen = [];
            stub = await startServer((req, res) => {
                seen.push({ method: req.method, url: req.url, apiKey: req.headers['x-api-key'] });
                if (req.method === 'POST') {
                    res.writeHead(200, { 'Content-Type': 'text/html' });
                    res.end(postBody);
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ id: 9, status: requestStatus }));
            });
            return loadClient(stub.url);
        }

        it('reads the request back and reports success when it now matches the decision', async () => {
            const client = await clientWith('<html>proxy</html>', 2);
            await expect(client.approveRequest(9)).resolves.toEqual({ success: true });
            expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
                'POST /api/v1/request/9/approve',
                'GET /api/v1/request/9',
            ]);
        });

        it('does not report success when the request still has another status', async () => {
            const client = await clientWith('<html>proxy</html>', 1);
            await expect(client.declineRequest(9)).resolves.toEqual({
                success: false,
                reason: 'unavailable',
            });
        });

        it('confirms a decline against the declined status', async () => {
            const client = await clientWith('', 3);
            await expect(client.declineRequest(9)).resolves.toEqual({ success: true });
        });
    });

    it('returns null, not an empty list, when the pending list cannot be read', async () => {
        const client = await clientAnswering(500, {});
        await expect(client.getPendingRequestsForReview()).resolves.toBeNull();
    });
});

describe('jellyseerr.ts JellyseerrClient — retry, options update and service lists', () => {
    let stub: Awaited<ReturnType<typeof startServer>>;
    let seen: Array<{ method?: string; url?: string; body: string }>;

    async function clientWith(
        answer: (req: http.IncomingMessage, body: string) => { status: number; body: unknown },
    ) {
        seen = [];
        stub = await startServer((req, res) => {
            let raw = '';
            req.on('data', (c) => (raw += c));
            req.on('end', () => {
                seen.push({ method: req.method, url: req.url, body: raw });
                const out = answer(req, raw);
                res.writeHead(out.status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(out.body));
            });
        });
        return loadClient(stub.url);
    }

    beforeEach(() => vi.resetModules());
    afterEach(async () => {
        vi.doUnmock('$lib/server/config.js');
        if (stub) await closeServer(stub.server);
    });

    it('retryRequest POSTs /request/{id}/retry', async () => {
        const client = await clientWith(() => ({ status: 200, body: { id: 4, status: 2 } }));
        await expect(client.retryRequest(4)).resolves.toEqual({ success: true });
        expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['POST /api/v1/request/4/retry']);
    });

    it.each([
        [404, 'not_found'],
        [409, 'not_failed'],
        [403, 'unauthorized'],
        [500, 'failed'],
    ] as const)('maps a Seerr %i on retry to %s', async (status, reason) => {
        const client = await clientWith(() => ({ status, body: { message: 'x' } }));
        await expect(client.retryRequest(4)).resolves.toEqual({ success: false, reason });
    });

    it('lists failed requests with filter=failed', async () => {
        const client = await clientWith(() => ({
            status: 200,
            body: { pageInfo: { results: 1 }, results: [{ id: 3, status: 4 }] },
        }));
        await expect(client.getFailedRequestsForReview()).resolves.toEqual({
            requests: [{ id: 3, status: 4 }],
            truncated: false,
        });
        expect(new URL(seen[0].url ?? '', 'http://x').searchParams.get('filter')).toBe('failed');
    });

    it('PUTs the options, then approves', async () => {
        const client = await clientWith((req) =>
            req.method === 'PUT'
                ? { status: 200, body: { id: 8, status: 1 } }
                : { status: 200, body: { id: 8, status: 2 } },
        );
        const update = {
            mediaType: 'tv' as const,
            seasons: [1, 2],
            serverId: 2,
            profileId: 5,
            rootFolder: '/tv',
        };
        await expect(client.approveRequestWithOptions(8, update)).resolves.toEqual({
            success: true,
        });
        expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
            'PUT /api/v1/request/8',
            'POST /api/v1/request/8/approve',
        ]);
        expect(JSON.parse(seen[0].body)).toEqual(update);
    });

    it('does not approve when the PUT answers 409 (not pending)', async () => {
        const client = await clientWith(() => ({ status: 409, body: { message: 'x' } }));
        await expect(
            client.approveRequestWithOptions(8, { mediaType: 'movie', serverId: 1, profileId: 2 }),
        ).resolves.toEqual({ success: false, reason: 'not_pending' });
        expect(seen).toHaveLength(1);
    });

    it('does not approve when Seerr answers the PUT with "no seasons available"', async () => {
        const client = await clientWith(() => ({
            status: 202,
            body: { message: 'No seasons available to request' },
        }));
        await expect(
            client.approveRequestWithOptions(8, { mediaType: 'tv', seasons: [1] }),
        ).resolves.toEqual({ success: false, reason: 'invalid_option', field: 'seasons' });
        expect(seen).toHaveLength(1);
    });

    it('does not approve when Seerr silently dropped some of the chosen seasons', async () => {
        const client = await clientWith(() => ({
            status: 200,
            body: { id: 8, status: 1, seasons: [{ seasonNumber: 1 }] },
        }));
        await expect(
            client.approveRequestWithOptions(8, { mediaType: 'tv', seasons: [1, 2] }),
        ).resolves.toEqual({
            success: false,
            reason: 'invalid_option',
            field: 'seasons',
            optionsApplied: true,
        });
        expect(seen.map((r) => r.method)).toEqual(['PUT']);
    });

    it('approves when the saved seasons equal the chosen ones', async () => {
        const client = await clientWith((req) =>
            req.method === 'PUT'
                ? {
                      status: 200,
                      body: { id: 8, seasons: [{ seasonNumber: 2 }, { seasonNumber: 1 }] },
                  }
                : { status: 200, body: { id: 8, status: 2 } },
        );
        await expect(
            client.approveRequestWithOptions(8, { mediaType: 'tv', seasons: [1, 2] }),
        ).resolves.toEqual({ success: true });
    });

    it.each([
        [500, 'failed'],
        [403, 'refused'],
        [401, 'unauthorized'],
        [409, 'not_pending'],
    ] as const)('maps a Seerr %i on the PUT to %s and never approves', async (status, reason) => {
        const client = await clientWith(() => ({
            status,
            body: { message: 'Series Quota exceeded.' },
        }));
        await expect(
            client.approveRequestWithOptions(8, { mediaType: 'tv', seasons: [1] }),
        ).resolves.toEqual({ success: false, reason });
        expect(seen.map((r) => r.method)).toEqual(['PUT']);
    });

    it('maps a Seerr 400 on the PUT to an invalid seasons choice', async () => {
        const client = await clientWith(() => ({
            status: 400,
            body: { message: 'Missing seasons' },
        }));
        await expect(
            client.approveRequestWithOptions(8, { mediaType: 'tv', seasons: [1] }),
        ).resolves.toEqual({ success: false, reason: 'invalid_option', field: 'seasons' });
        expect(seen).toHaveLength(1);
    });

    it('reports not_found for a PUT 404 only when a re-read confirms the request is gone', async () => {
        const gone = await clientWith(() => ({ status: 404, body: {} }));
        await expect(
            gone.approveRequestWithOptions(8, { mediaType: 'movie', serverId: 1, profileId: 2 }),
        ).resolves.toEqual({ success: false, reason: 'not_found' });
        expect(seen.map((r) => r.method)).toEqual(['PUT', 'GET']);
        await closeServer(stub.server);
        vi.resetModules();

        const there = await clientWith((req) =>
            req.method === 'PUT'
                ? { status: 404, body: {} }
                : { status: 200, body: { id: 8, status: 1 } },
        );
        await expect(
            there.approveRequestWithOptions(8, { mediaType: 'movie', serverId: 1, profileId: 2 }),
        ).resolves.toEqual({ success: false, reason: 'failed' });
        expect(seen.map((r) => r.method)).toEqual(['PUT', 'GET']);
    });

    it('reports unavailable for a PUT answer that is not JSON, without approving', async () => {
        seen = [];
        stub = await startServer((req, res) => {
            seen.push({ method: req.method, url: req.url, body: '' });
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html>proxy</html>');
        });
        const client = await loadClient(stub.url);
        await expect(
            client.approveRequestWithOptions(8, { mediaType: 'movie', serverId: 1, profileId: 2 }),
        ).resolves.toEqual({ success: false, reason: 'unavailable' });
        expect(seen).toHaveLength(1);
    });

    it('flags optionsApplied when the PUT landed and the approve failed', async () => {
        const client = await clientWith((req) =>
            req.method === 'PUT'
                ? { status: 200, body: { id: 8, status: 1 } }
                : { status: 409, body: { message: 'x' } },
        );
        await expect(
            client.approveRequestWithOptions(8, { mediaType: 'movie', serverId: 1, profileId: 2 }),
        ).resolves.toEqual({ success: false, reason: 'not_pending', optionsApplied: true });
    });

    describe('retry read-back after an untrustworthy answer', () => {
        async function retryClient(status: number) {
            seen = [];
            stub = await startServer((req, res) => {
                seen.push({ method: req.method, url: req.url, body: '' });
                if (req.method === 'POST') {
                    res.writeHead(200, { 'Content-Type': 'text/html' });
                    res.end('<html>proxy</html>');
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ id: 4, status }));
            });
            return loadClient(stub.url);
        }

        it('counts approved as success', async () => {
            const client = await retryClient(2);
            await expect(client.retryRequest(4)).resolves.toEqual({ success: true });
        });

        it.each([4, 5])('does not count status %i as success', async (status) => {
            const client = await retryClient(status);
            await expect(client.retryRequest(4)).resolves.toEqual({
                success: false,
                reason: 'unavailable',
            });
        });
    });

    it('reads the servers and the details of one server', async () => {
        const client = await clientWith((req) =>
            req.url?.endsWith('/service/sonarr')
                ? { status: 200, body: [{ id: 1, name: 'A', is4k: false, isDefault: true }] }
                : {
                      status: 200,
                      body: {
                          server: { id: 1, name: 'A' },
                          profiles: [{ id: 3, name: 'HD' }],
                          rootFolders: [{ path: '/tv' }],
                      },
                  },
        );
        await expect(client.getServiceServers('sonarr')).resolves.toHaveLength(1);
        await expect(client.getServiceDetails('sonarr', 1)).resolves.toMatchObject({
            profiles: [{ id: 3, name: 'HD' }],
            rootFolders: [{ path: '/tv' }],
        });
        expect(seen.map((r) => r.url)).toEqual([
            '/api/v1/service/sonarr',
            '/api/v1/service/sonarr/1',
        ]);
    });
});

describe('matchSeerrUser', () => {
    const load = async () => (await import('./jellyseerr.js')).matchSeerrUser;
    const u = (id: number, over: Record<string, unknown> = {}) =>
        ({ id, email: `${id}@x`, displayName: `user${id}`, ...over }) as never;

    it('takes a single Jellyfin link first, for reads and for acting', async () => {
        const match = await load();
        const users = [u(1, { displayName: 'anna' }), u(2, { jellyfinUsername: 'Anna' })];
        expect(match(users, 'anna')?.id).toBe(2);
        expect(match(users, 'anna', { callerIsAdmin: false })?.id).toBe(2);
    });

    it('refuses an ambiguous match when acting', async () => {
        const match = await load();
        const twoLinks = [u(1, { jellyfinUsername: 'anna' }), u(2, { jellyfinUsername: 'ANNA' })];
        expect(match(twoLinks, 'anna', { callerIsAdmin: false })).toBeNull();
        const twoNames = [u(1, { username: 'anna' }), u(2, { displayName: 'Anna' })];
        expect(match(twoNames, 'anna', { callerIsAdmin: true })).toBeNull();
        expect(match(twoNames, 'anna')?.id).toBe(1);
    });

    it('never acts as a Seerr admin or request manager matched only by an editable name, unless the caller is an admin', async () => {
        const match = await load();
        for (const permissions of [2, 16, 2 | 32, 16 | 128]) {
            const users = [u(1, { displayName: 'boss', permissions })];
            expect(match(users, 'boss', { callerIsAdmin: false }), String(permissions)).toBeNull();
            expect(match(users, 'boss', { callerIsAdmin: true })?.id).toBe(1);
            expect(match(users, 'boss')?.id).toBe(1);
        }
        // A plain or auto-approve user (a family member) still matches by name.
        for (const permissions of [32, 32 | 128, 32 | 256 | 512]) {
            expect(
                match([u(1, { username: 'kid', permissions })], 'kid', { callerIsAdmin: false })
                    ?.id,
            ).toBe(1);
        }
    });
});

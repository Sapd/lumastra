// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
    getPendingRequestsForReview: vi.fn(),
    getMediaByTmdbId: vi.fn(),
    approveRequest: vi.fn(),
    declineRequest: vi.fn(),
    retryRequest: vi.fn(),
    getFailedRequestsForReview: vi.fn(),
    getRequestForEdit: vi.fn(),
    getServiceServers: vi.fn(),
    getServiceDetails: vi.fn(),
    getRequestSeasons: vi.fn(),
    getOriginalLanguage: vi.fn(),
    approveRequestWithOptions: vi.fn(),
}));
vi.mock('$lib/server/jellyseerr.js', () => ({
    jellyseerrClient: client,
    RequestStatus: { PENDING_APPROVAL: 1, APPROVED: 2, DECLINED: 3, FAILED: 4, COMPLETED: 5 },
}));

const {
    listPendingRequests,
    decideRequest,
    toItem,
    resetArrRequestDetailsCache,
    getPendingRequestCount,
    invalidatePendingRequestCount,
    approveRequestWithOptions,
    loadRequestOptions,
} = await import('./arr-admin-requests.service.js');

function request(over: Record<string, unknown> = {}) {
    return {
        id: 1,
        status: 1,
        type: 'movie',
        is4k: false,
        createdAt: '2026-12-01T10:00:00.000Z',
        media: { tmdbId: 603, mediaType: 'movie' },
        requestedBy: { id: 9, email: 'a@example.com', displayName: 'Alice' },
        ...over,
    } as never;
}

function listed(requests: unknown[], truncated = false) {
    client.getPendingRequestsForReview.mockResolvedValue({ requests, truncated });
}

beforeEach(() => {
    Object.values(client).forEach((fn) => fn.mockReset());
    resetArrRequestDetailsCache();
});
afterEach(() => {
    vi.useRealTimers();
});

describe('toItem', () => {
    it('takes title, year and poster from the lookup and keys the poster by TMDB id', () => {
        const item = toItem(
            request({ id: 7, type: 'tv', media: { tmdbId: 1396 }, seasons: [{ seasonNumber: 2 }] }),
            { name: 'Example Show', firstAirDate: '2024-03-05', posterPath: '/p.jpg' } as never,
        );
        expect(item).toEqual({
            id: 7,
            mediaType: 'tv',
            title: 'Example Show',
            year: 2024,
            posterUrl: '/api/image/tmdb:1396:tv/poster',
            seasons: [2],
            requestedBy: 'Alice',
            requestedAt: '2026-12-01T10:00:00.000Z',
            is4k: false,
            status: 'pending',
        });
    });

    it('takes the year from releaseDate for a movie', () => {
        const item = toItem(request(), { title: 'Film', releaseDate: '1999-03-31' } as never);
        expect(item).toMatchObject({ title: 'Film', year: 1999 });
    });

    it('falls back to the title, date and poster in the list entry', () => {
        const item = toItem(
            request({
                mediaInfo: { title: 'Listed Title', releaseDate: '2001-05-05', posterPath: '/x' },
            }),
            null,
        );
        expect(item).toMatchObject({
            title: 'Listed Title',
            year: 2001,
            posterUrl: '/api/image/tmdb:603:movie/poster',
        });
    });

    it('falls back from display name to username to email to an empty requester', () => {
        const who = (requestedBy: unknown) =>
            toItem(request({ requestedBy }), null)?.requestedBy;
        expect(who({ displayName: '  ', username: 'alice', email: 'a@example.com' })).toBe('alice');
        expect(who({ displayName: '', username: '', email: 'a@example.com' })).toBe(
            'a@example.com',
        );
        expect(who({ displayName: null })).toBe('');
        expect(who(null)).toBe('');
        expect(who(undefined)).toBe('');
    });

    it('gives a row without a TMDB id no poster', () => {
        const item = toItem(
            request({ media: {}, mediaInfo: { posterPath: '/x' } }),
            { posterPath: '/y' } as never,
        );
        expect(item).toMatchObject({ posterUrl: null, title: null });
    });

    it('survives a missing media object, dates and seasons', () => {
        const item = toItem(
            request({ media: undefined, createdAt: undefined, seasons: 'oops', type: 'tv' }),
            null,
        );
        expect(item).toMatchObject({ requestedAt: '', seasons: [], posterUrl: null });
    });

    it('drops a row with no usable id or media type', () => {
        expect(toItem(request({ id: null }), null)).toBeNull();
        expect(toItem(request({ type: 'music', media: {} }), null)).toBeNull();
    });
});

describe('listPendingRequests', () => {
    it('keeps Seerr order and looks up each title once with its own type', async () => {
        const requests = Array.from({ length: 7 }, (_, i) =>
            request({
                id: 100 + i,
                type: i % 2 ? 'tv' : 'movie',
                media: { tmdbId: 1000 + i },
            }),
        );
        listed(requests);
        client.getMediaByTmdbId.mockImplementation(async (tmdbId: number, type: string) => ({
            title: `T${tmdbId}`,
            posterPath: `/${type}`,
        }));
        const out = await listPendingRequests();
        expect(out.ok && out.items.map((i) => i.id)).toEqual([100, 101, 102, 103, 104, 105, 106]);
        expect(out.ok && out.items.map((i) => i.title)).toEqual(
            requests.map((_, i) => `T${1000 + i}`),
        );
        expect(client.getMediaByTmdbId).toHaveBeenCalledTimes(7);
        expect(client.getMediaByTmdbId).toHaveBeenCalledWith(1001, 'tv');
        expect(client.getMediaByTmdbId).toHaveBeenCalledWith(1002, 'movie');
        expect(out).toMatchObject({ truncatedPending: false, titlesIncomplete: false });
    });

    it('skips the lookup for rows whose list entry already has title and poster', async () => {
        listed([
            request({ id: 1, mediaInfo: { title: 'Known', posterPath: '/k' } }),
            request({ id: 2, media: { tmdbId: 700 } }),
        ]);
        client.getMediaByTmdbId.mockResolvedValue({ title: 'Looked up' });
        const out = await listPendingRequests();
        expect(client.getMediaByTmdbId).toHaveBeenCalledExactlyOnceWith(700, 'movie');
        expect(out.ok && out.items.map((i) => i.title)).toEqual(['Known', 'Looked up']);
    });

    it('does not look up a row without a TMDB id', async () => {
        listed([request({ media: {} })]);
        const out = await listPendingRequests();
        expect(client.getMediaByTmdbId).not.toHaveBeenCalled();
        expect(out).toMatchObject({ ok: true, titlesIncomplete: true });
    });

    it('reuses a looked-up title within the TTL and dedupes concurrent lookups', async () => {
        listed([request({ id: 1 }), request({ id: 2 })]);
        client.getMediaByTmdbId.mockResolvedValue({ title: 'Same' });
        await listPendingRequests();
        expect(client.getMediaByTmdbId).toHaveBeenCalledTimes(1);
        await listPendingRequests();
        expect(client.getMediaByTmdbId).toHaveBeenCalledTimes(1);
    });

    it('never remembers a failed lookup', async () => {
        listed([request()]);
        client.getMediaByTmdbId.mockResolvedValueOnce(null).mockResolvedValueOnce({ title: 'Ok' });
        const first = await listPendingRequests();
        expect(first).toMatchObject({ titlesIncomplete: true });
        const second = await listPendingRequests();
        expect(second.ok && second.items[0].title).toBe('Ok');
    });

    it('returns rows without a title once the deadline passes, and flags it', async () => {
        vi.useFakeTimers();
        listed([request({ id: 1 }), request({ id: 2, media: { tmdbId: 604 } })]);
        client.getMediaByTmdbId.mockImplementation(
            () => new Promise(() => undefined) as Promise<never>,
        );
        const pending = listPendingRequests();
        await vi.advanceTimersByTimeAsync(10_001);
        const out = await pending;
        expect(out).toMatchObject({ ok: true, titlesIncomplete: true });
        expect(out.ok && out.items.map((i) => [i.id, i.title])).toEqual([
            [1, null],
            [2, null],
        ]);
    });

    it('skips one unreadable row without failing the list', async () => {
        listed([request({ id: 1 }), null, request({ id: 3, media: { tmdbId: 605 } })]);
        client.getMediaByTmdbId.mockResolvedValue({ title: 'T' });
        const out = await listPendingRequests();
        expect(out.ok && out.items.map((i) => i.id)).toEqual([1, 3]);
    });

    it('passes the truncation flag through', async () => {
        listed([], true);
        await expect(listPendingRequests()).resolves.toMatchObject({ ok: true, truncatedPending: true });
    });

    it('reports unavailable when Seerr could not be read', async () => {
        client.getPendingRequestsForReview.mockResolvedValue(null);
        await expect(listPendingRequests()).resolves.toEqual({ ok: false, reason: 'unavailable' });
    });
});

describe('decideRequest', () => {
    it('routes approve and decline to the matching client method', async () => {
        client.approveRequest.mockResolvedValue({ success: true });
        client.declineRequest.mockResolvedValue({ success: true });
        await decideRequest(5, 'approve');
        expect(client.approveRequest).toHaveBeenCalledWith(5);
        expect(client.declineRequest).not.toHaveBeenCalled();
        await decideRequest(6, 'decline');
        expect(client.declineRequest).toHaveBeenCalledWith(6);
    });
});

describe('pending count', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => request({ id: i + 1 }));

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
        invalidatePendingRequestCount();
    });

    it('counts exactly the rows the page lists (unusable rows are not counted)', async () => {
        listed([...rows(2), request({ id: 0 }), request({ id: 9, type: 'music', media: {} })], true);
        expect(await getPendingRequestCount()).toEqual({ count: 2, truncated: true });
    });

    it('is null when Seerr cannot be asked', async () => {
        client.getPendingRequestsForReview.mockResolvedValue(null);
        expect(await getPendingRequestCount()).toBeNull();
    });

    it('shares one Seerr call between concurrent and repeated reads, then expires after a minute', async () => {
        listed(rows(3));
        const [a, b] = await Promise.all([getPendingRequestCount(), getPendingRequestCount()]);
        expect(a).toEqual({ count: 3, truncated: false });
        expect(b).toEqual(a);
        await getPendingRequestCount();
        expect(client.getPendingRequestsForReview).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(59_000);
        await getPendingRequestCount();
        expect(client.getPendingRequestsForReview).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(2_000);
        await getPendingRequestCount();
        expect(client.getPendingRequestsForReview).toHaveBeenCalledTimes(2);
    });

    it('retries a failed read sooner than a good one', async () => {
        client.getPendingRequestsForReview.mockRejectedValue(new Error('down'));
        expect(await getPendingRequestCount()).toBeNull();
        vi.advanceTimersByTime(10_000);
        await getPendingRequestCount();
        expect(client.getPendingRequestsForReview).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(6_000);
        listed(rows(1));
        expect(await getPendingRequestCount()).toEqual({ count: 1, truncated: false });
        expect(client.getPendingRequestsForReview).toHaveBeenCalledTimes(2);
    });

    it('gives up on a Seerr that never answers and does not stay stuck', async () => {
        client.getPendingRequestsForReview.mockReturnValue(new Promise(() => undefined));
        const first = getPendingRequestCount();
        await vi.advanceTimersByTimeAsync(9_000);
        expect(await first).toBeNull();
        // The failure TTL passes and a later read asks again.
        await vi.advanceTimersByTimeAsync(16_000);
        listed(rows(2));
        expect(await getPendingRequestCount()).toEqual({ count: 2, truncated: false });
    });

    it('forgets the cached count after a successful decision', async () => {
        listed(rows(3));
        await getPendingRequestCount();
        client.approveRequest.mockResolvedValue({ success: true });
        await decideRequest(1, 'approve');
        listed(rows(2));
        expect(await getPendingRequestCount()).toEqual({ count: 2, truncated: false });
    });

    it('keeps the cache after a decision that failed', async () => {
        listed(rows(3));
        await getPendingRequestCount();
        client.declineRequest.mockResolvedValue({ success: false, reason: 'failed' });
        await decideRequest(1, 'decline');
        listed(rows(1));
        expect(await getPendingRequestCount()).toEqual({ count: 3, truncated: false });
    });
});

describe('failed requests', () => {
    it('lists failed requests after the pending ones, marked as failed', async () => {
        listed([request({ id: 1 })]);
        client.getFailedRequestsForReview.mockResolvedValue({
            requests: [request({ id: 2, status: 4 })],
            truncated: false,
        });
        client.getMediaByTmdbId.mockResolvedValue(null);
        const out = await listPendingRequests();
        expect(out.ok && out.items.map((i) => [i.id, i.status])).toEqual([
            [1, 'pending'],
            [2, 'failed'],
        ]);
    });

    it('still shows the pending list when only the failed list cannot be read', async () => {
        listed([request({ id: 1 })]);
        client.getFailedRequestsForReview.mockResolvedValue(null);
        client.getMediaByTmdbId.mockResolvedValue(null);
        const out = await listPendingRequests();
        expect(out.ok && out.items).toHaveLength(1);
    });

    it('routes retry to the client', async () => {
        client.retryRequest.mockResolvedValue({ success: true });
        await decideRequest(5, 'retry');
        expect(client.retryRequest).toHaveBeenCalledWith(5);
    });
});

describe('approve with options', () => {
    const tvRequest = {
        id: 20,
        status: 1,
        type: 'tv',
        is4k: false,
        serverId: 1,
        profileId: 10,
        rootFolder: '/tv',
        seasons: [{ seasonNumber: 1 }],
        media: { tmdbId: 1396, mediaType: 'tv' },
    };
    const server = (id: number, profiles: number[], folders: string[]) => ({
        server: { id, name: `S${id}`, is4k: false, isDefault: id === 1, activeProfileId: profiles[0], activeDirectory: folders[0] },
        profiles: profiles.map((p) => ({ id: p, name: `P${p}` })),
        rootFolders: folders.map((path) => ({ path })),
    });

    beforeEach(() => {
        client.getRequestForEdit.mockResolvedValue(tvRequest);
        client.getServiceServers.mockResolvedValue([
            { id: 1, is4k: false },
            { id: 2, is4k: false },
            { id: 3, is4k: true },
        ]);
        client.getServiceDetails.mockImplementation(async (_k: string, id: number) =>
            id === 1 ? server(1, [10, 11], ['/tv', '/anime']) : server(2, [20], ['/other']),
        );
        client.getRequestSeasons.mockResolvedValue([
            { seasonNumber: 1, name: 'S1', isPending: true },
            { seasonNumber: 2, name: 'S2', isPending: false },
            { seasonNumber: 3, name: 'S3', isPending: true },
        ]);
        client.approveRequest.mockResolvedValue({ success: true });
        client.approveRequestWithOptions.mockResolvedValue({ success: true });
    });

    it('offers only servers of the request kind and 4K-ness, and seasons Seerr can still take', async () => {
        const out = await loadRequestOptions(20);
        expect(out.ok && out.options.servers.map((s) => s.id)).toEqual([1, 2]);
        expect(out.ok && out.options.seasons.map((s) => s.seasonNumber)).toEqual([1, 2]);
        expect(client.getServiceServers).toHaveBeenCalledWith('sonarr');
    });

    it('forgets the cached nav count after an approve with options', async () => {
        invalidatePendingRequestCount();
        listed([request({ id: 1 }), request({ id: 2 })]);
        await getPendingRequestCount();
        await approveRequestWithOptions(20, { profileId: 11 });
        listed([request({ id: 1 })]);
        expect(await getPendingRequestCount()).toEqual({ count: 1, truncated: false });
    });

    it('behaves as a plain approve when the chosen options equal the current ones', async () => {
        const out = await approveRequestWithOptions(20, { seasons: [1], serverId: 1, profileId: 10, rootFolder: '/tv' });
        expect(out).toEqual({ success: true, applied: null });
        expect(client.approveRequest).toHaveBeenCalledWith(20);
        expect(client.approveRequestWithOptions).not.toHaveBeenCalled();
    });

    it('updates seasons and profile, then approves', async () => {
        await approveRequestWithOptions(20, { seasons: [2, 1], serverId: 1, profileId: 11 });
        expect(client.approveRequestWithOptions).toHaveBeenCalledWith(20, {
            mediaType: 'tv',
            seasons: [1, 2],
            serverId: 1,
            profileId: 11,
            rootFolder: '/tv',
        });
        expect(client.approveRequest).not.toHaveBeenCalled();
    });

    it('moves to another server with its default folder', async () => {
        await approveRequestWithOptions(20, { serverId: 2, profileId: 20 });
        expect(client.approveRequestWithOptions).toHaveBeenCalledWith(
            20,
            expect.objectContaining({ serverId: 2, profileId: 20, rootFolder: '/other' }),
        );
    });

    it.each([
        ['unknown server', { serverId: 9, profileId: 10 }, 'serverId'],
        ['4K server for a regular request', { serverId: 3, profileId: 10 }, 'serverId'],
        ['unknown profile', { serverId: 1, profileId: 99 }, 'profileId'],
        ['profile of another server', { serverId: 1, profileId: 20 }, 'profileId'],
        ['server change without a profile', { serverId: 2 }, 'profileId'],
        ['unknown folder', { serverId: 1, profileId: 11, rootFolder: '/nope' }, 'rootFolder'],
        ['season not in the show', { seasons: [1, 9] }, 'seasons'],
        ['season Seerr tracks elsewhere', { seasons: [3] }, 'seasons'],
        ['no season at all', { seasons: [] }, 'seasons'],
    ] as const)('refuses %s before changing anything', async (_why, chosen, field) => {
        await expect(approveRequestWithOptions(20, chosen as never)).resolves.toEqual({
            success: false,
            reason: 'invalid_option',
            field,
            applied: null,
        });
        expect(client.approveRequestWithOptions).not.toHaveBeenCalled();
        expect(client.approveRequest).not.toHaveBeenCalled();
    });

    it('reports a request that is no longer pending', async () => {
        client.getRequestForEdit.mockResolvedValue({ ...tvRequest, status: 2 });
        await expect(approveRequestWithOptions(20, { seasons: [2] })).resolves.toEqual({
            success: false,
            reason: 'not_pending',
            applied: null,
        });
    });

    it('treats a request without a TMDB id (series) as unsupported, not as Seerr being down', async () => {
        client.getRequestForEdit.mockResolvedValue({ ...tvRequest, media: { mediaType: 'tv' } });
        await expect(approveRequestWithOptions(20, { seasons: [2] })).resolves.toMatchObject({
            success: false,
            reason: 'unsupported',
        });
    });

    it('keeps serverId, profileId, rootFolder, language profile and tags on a seasons-only edit', async () => {
        client.getRequestForEdit.mockResolvedValue({ ...tvRequest, languageProfileId: 4, tags: [7] });
        await approveRequestWithOptions(20, { seasons: [1, 2] });
        expect(client.approveRequestWithOptions).toHaveBeenCalledWith(20, {
            mediaType: 'tv',
            seasons: [1, 2],
            serverId: 1,
            profileId: 10,
            rootFolder: '/tv',
            languageProfileId: 4,
            tags: [7],
        });
    });

    it('applies a root-folder-only change and keeps the seasons', async () => {
        const out = await approveRequestWithOptions(20, { rootFolder: '/anime' });
        expect(client.approveRequestWithOptions).toHaveBeenCalledWith(
            20,
            expect.objectContaining({ seasons: [1], serverId: 1, profileId: 10, rootFolder: '/anime' }),
        );
        expect(out).toMatchObject({ applied: { serverId: 1, profileId: 10, rootFolder: '/anime' } });
    });

    it('does not 422 a profile-only call for a request that holds the default server (null ids)', async () => {
        client.getRequestForEdit.mockResolvedValue({
            ...tvRequest,
            serverId: null,
            profileId: null,
            rootFolder: null,
        });
        await approveRequestWithOptions(20, { profileId: 11 });
        expect(client.approveRequestWithOptions).toHaveBeenCalledWith(
            20,
            expect.objectContaining({ serverId: 1, profileId: 11 }),
        );
    });

    it('treats naming the default server as unchanged when the request holds none', async () => {
        client.getRequestForEdit.mockResolvedValue({
            ...tvRequest,
            serverId: null,
            profileId: null,
            rootFolder: null,
        });
        await approveRequestWithOptions(20, { serverId: 1, profileId: 10, rootFolder: '/tv' });
        expect(client.approveRequest).toHaveBeenCalledWith(20);
        expect(client.approveRequestWithOptions).not.toHaveBeenCalled();
    });

    it('refuses a placement-only edit of a series that names no seasons, instead of widening it', async () => {
        client.getRequestForEdit.mockResolvedValue({ ...tvRequest, seasons: [] });
        await expect(
            approveRequestWithOptions(20, { serverId: 1, profileId: 11 }),
        ).resolves.toMatchObject({ success: false, reason: 'invalid_option', field: 'seasons' });
        expect(client.approveRequestWithOptions).not.toHaveBeenCalled();
    });

    it('accepts that edit once seasons are picked', async () => {
        client.getRequestForEdit.mockResolvedValue({ ...tvRequest, seasons: [] });
        await approveRequestWithOptions(20, { serverId: 1, profileId: 11, seasons: [2] });
        expect(client.approveRequestWithOptions).toHaveBeenCalledWith(
            20,
            expect.objectContaining({ seasons: [2], profileId: 11 }),
        );
    });

    it('a film with seasons is refused without asking Seerr to change anything', async () => {
        client.getRequestForEdit.mockResolvedValue({
            id: 21,
            status: 1,
            type: 'movie',
            is4k: false,
            serverId: 1,
            profileId: 10,
            rootFolder: '/m',
            media: { tmdbId: 603, mediaType: 'movie' },
        });
        await expect(approveRequestWithOptions(21, { seasons: [1] })).resolves.toMatchObject({
            reason: 'invalid_option',
            field: 'seasons',
        });
        expect(client.getRequestSeasons).not.toHaveBeenCalled();
        expect(client.approveRequestWithOptions).not.toHaveBeenCalled();
    });

    it('carries the new server\'s language profile and clears tags on a server change', async () => {
        client.getServiceDetails.mockImplementation(async (_k: string, id: number) =>
            id === 1
                ? server(1, [10, 11], ['/tv', '/anime'])
                : {
                      ...server(2, [20], ['/other']),
                      server: { ...server(2, [20], ['/other']).server, activeLanguageProfileId: 8 },
                  },
        );
        client.getRequestForEdit.mockResolvedValue({ ...tvRequest, languageProfileId: 4, tags: [7] });
        await approveRequestWithOptions(20, { serverId: 2, profileId: 20, rootFolder: '/other' });
        expect(client.approveRequestWithOptions).toHaveBeenCalledWith(
            20,
            expect.objectContaining({ serverId: 2, languageProfileId: 8, tags: [] }),
        );
    });

    it('asks Seerr for seasons of the request\'s own 4K-ness', async () => {
        await loadRequestOptions(20);
        expect(client.getRequestSeasons).toHaveBeenCalledWith(1396, { is4k: false });
    });

    it('flags servers whose details could not be loaded', async () => {
        client.getServiceDetails.mockImplementation(async (_k: string, id: number) =>
            id === 1 ? server(1, [10], ['/tv']) : null,
        );
        const out = await loadRequestOptions(20);
        expect(out.ok && out.options.serversIncomplete).toBe(true);
    });

    it('drops invalid ids and defaults empty names from Seerr', async () => {
        client.getServiceDetails.mockImplementation(async (_k: string, id: number) => ({
            ...server(id, [10], ['/tv']),
            server: { ...server(id, [10], ['/tv']).server, name: '' },
            profiles: [{ id: 10, name: '' }, { id: 'x', name: 'bad' }],
        }));
        const out = await loadRequestOptions(20);
        expect(out.ok && out.options.servers[0]).toMatchObject({
            name: '#1',
            profiles: [{ id: 10, name: '#10' }],
        });
    });
});

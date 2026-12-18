// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * prod 2026-12-18: TMDB withdrew four Ted Lasso episode stills (its CDN answered 403).
 * The automatically elected thumb was the TMDB reference, every episode also had its
 * own extracted frame on disk, and viewers got the placeholder. An automatic remote
 * election that cannot be fetched must fall back to a local picture; an admin's or
 * user's locked choice must not be replaced silently.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockResolveSelected, mockGetLocalFallback } = vi.hoisted(() => ({
    mockResolveSelected: vi.fn(),
    mockGetLocalFallback: vi.fn(),
}));

vi.mock('../image-descriptor/selected.js', () => ({
    resolveSelectedImageCandidate: mockResolveSelected,
}));
vi.mock('$lib/server/database/queries/image-candidates.queries.js', async (importOriginal) => ({
    ...(await importOriginal<
        typeof import('$lib/server/database/queries/image-candidates.queries.js')
    >()),
    getLocalFallbackImageCandidate: mockGetLocalFallback,
}));

import { ImageProxyService } from './service.js';

const EPISODE = '1a28f548-ee07-444c-b949-05cb57e4949e';

const remoteStill = {
    id: '11111111-1111-4111-8111-111111111111',
    media_item_id: EPISODE,
    artwork_type: 'thumb',
    provider: 'tmdb',
    provider_ref: '/6FuGBZrNxkn3nsAG5Fg5whBxCsL.jpg',
    remote_url: null,
    file_path: null,
    language: '',
    width: null,
    height: null,
    chosen_by: 'auto',
    fetched_at: '2026-07-17',
    locked: false,
    selected: true,
    sort_order: 0,
    contentRevision: 'rev-remote',
};

const localFrame = {
    ...remoteStill,
    id: '33333333-3333-4333-8333-333333333333',
    provider: 'frame-extract',
    provider_ref: `/data/series/Show/Season 04/${EPISODE}-frame-thumb.jpg`,
    remote_url: 'generated:ffmpeg',
    file_path: `/data/series/Show/Season 04/${EPISODE}-frame-thumb.jpg`,
    selected: false,
    contentRevision: undefined,
};

const frameBytes = {
    buffer: Buffer.from('frame'),
    contentType: 'image/webp',
    cacheControl: 'public, max-age=604800',
    cacheStatus: 'MISS',
    servedRevision: 'should-not-survive',
};

function makeService() {
    const service = new ImageProxyService({} as never);
    const serveImageCandidate = vi.fn(async (candidate: { id: string }) =>
        candidate.id === localFrame.id ? frameBytes : null,
    );
    Object.assign(service, {
        cachedGetImageMetadata: vi.fn().mockResolvedValue({ id: EPISODE, media_type: 'episode' }),
        serveImageCandidate,
        maybeSaveBlurhash: vi.fn().mockResolvedValue(undefined),
    });
    return { service, serveImageCandidate };
}

describe('getImageByCatalogId: unreachable automatic remote election', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('serves the local frame instead of the placeholder', async () => {
        mockResolveSelected.mockResolvedValue(remoteStill);
        mockGetLocalFallback.mockResolvedValue(localFrame);
        const { service, serveImageCandidate } = makeService();

        const result = await service.getImageByCatalogId(EPISODE, 'thumb');

        expect(mockGetLocalFallback).toHaveBeenCalledWith(
            expect.anything(),
            EPISODE,
            'thumb',
            remoteStill.id,
        );
        expect(serveImageCandidate).toHaveBeenCalledTimes(2);
        expect(result?.buffer.toString()).toBe('frame');
        // Not the elected identity's bytes: must not be cached under its revision.
        expect(result?.servedRevision).toBeUndefined();
        expect(result?.provenance).toEqual({
            provider: 'frame-extract',
            providerRef: localFrame.provider_ref,
        });
    });

    it('keeps a locked admin choice as chosen (no silent replacement)', async () => {
        mockResolveSelected.mockResolvedValue({
            ...remoteStill,
            chosen_by: 'admin',
            locked: true,
        });
        mockGetLocalFallback.mockResolvedValue(localFrame);
        const { service } = makeService();

        await expect(service.getImageByCatalogId(EPISODE, 'thumb')).resolves.toBeNull();
        expect(mockGetLocalFallback).not.toHaveBeenCalled();
    });

    it('does not repeat the local picture for gallery indexes', async () => {
        mockResolveSelected.mockResolvedValue({ ...remoteStill, artwork_type: 'backdrop' });
        mockGetLocalFallback.mockResolvedValue(localFrame);
        const { service } = makeService();

        await expect(
            service.getImageByCatalogId(EPISODE, 'backdrop', { index: 2 }),
        ).resolves.toBeNull();
        expect(mockGetLocalFallback).not.toHaveBeenCalled();
    });

    it('returns null when there is no local picture to fall back to', async () => {
        mockResolveSelected.mockResolvedValue(remoteStill);
        mockGetLocalFallback.mockResolvedValue(null);
        const { service } = makeService();

        await expect(service.getImageByCatalogId(EPISODE, 'thumb')).resolves.toBeNull();
    });

    it('does not look for a fallback when the elected remote is served', async () => {
        mockResolveSelected.mockResolvedValue(remoteStill);
        const { service, serveImageCandidate } = makeService();
        serveImageCandidate.mockResolvedValueOnce({ ...frameBytes, servedRevision: 'rev-remote' });

        const result = await service.getImageByCatalogId(EPISODE, 'thumb');

        expect(result).not.toBeNull();
        expect(mockGetLocalFallback).not.toHaveBeenCalled();
    });
});

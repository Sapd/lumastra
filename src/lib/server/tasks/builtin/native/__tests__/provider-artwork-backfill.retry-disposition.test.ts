// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Retry disposition of per-item outcomes — regression coverage for the
 * 2026-07-30 prod incident in which the provider-artwork tasks fed their own
 * circuit breakers a steady stream of failures over conditions that retrying
 * could never change.
 *
 * Two independent halves, both about the SAME question: "is this outcome a
 * failure, or a decision?"
 *
 *  1. Lane A — a REFUSED payload (TMDB's SVG logos, oversized bodies) used to
 *     share the retryable `fetch-failed` reason. 29 items ground toward
 *     `maxAttempts: 30`, 145 failed runs in 24h, re-deriving the same refusal
 *     each time. It must be terminal, and a genuine transport failure must
 *     stay retryable.
 *
 *  2. Lane B — a season failing the backfill gate threw `kind: 'transient'`.
 *     Only transient/fatal failures count toward the circuit breaker
 *     (runner.ts:3619), so a handful of catalog-only `Specials` seasons
 *     re-enqueued by every series sync opened the circuit and paused the whole
 *     stage. It must throw `kind: 'permanent'`.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TaskError } from '@sapd/lumastra-plugin-sdk';

const {
    mockConsumeBudget,
    mockPeekBudget,
    mockCheckHeadroom,
    mockGetWinningProviderArtworkPath,
    mockGetSeasonBackfillTarget,
    mockGetOwnLocalArtwork,
    mockMaterializeProviderArtwork,
    mockGetStageAttempt,
    mockGetLocalFallbackImageCandidate,
    mockGetSelectedImageCandidate,
    configState,
} = vi.hoisted(() => ({
    mockGetSelectedImageCandidate: vi.fn(),
    mockGetStageAttempt: vi.fn(),
    mockGetLocalFallbackImageCandidate: vi.fn(),
    mockConsumeBudget: vi.fn(),
    mockPeekBudget: vi.fn(),
    mockCheckHeadroom: vi.fn(),
    mockGetWinningProviderArtworkPath: vi.fn(),
    mockGetSeasonBackfillTarget: vi.fn(),
    mockGetOwnLocalArtwork: vi.fn(),
    mockMaterializeProviderArtwork: vi.fn(),
    configState: {
        PROVIDER_ARTWORK_BACKFILL_ENABLED: true,
        PROVIDER_ARTWORK_MIN_FREE_GB: 0,
        PROVIDER_ARTWORK_MAX_ITEMS_PER_HOUR: 2000,
        TMDB_API_KEY: 'test-key',
    },
}));

vi.mock('../../../registry.js', () => ({ registry: { registerTask: vi.fn() } }));
vi.mock('../../../../utils/artwork-rate-budget.js', () => ({
    peekArtworkBudget: mockPeekBudget,
    consumeArtworkBudget: mockConsumeBudget,
}));
vi.mock('../../../../utils/artwork-volume-headroom.js', () => ({
    checkArtworkDiskHeadroom: mockCheckHeadroom,
}));
vi.mock('../../../../config.js', () => ({ config: configState }));
vi.mock('../../../../database/queries/provider-artwork.queries.js', () => ({
    getWinningProviderArtworkPath: mockGetWinningProviderArtworkPath,
    getSeasonBackfillTarget: mockGetSeasonBackfillTarget,
}));
vi.mock('../../../../database/queries/media-artwork.queries.js', () => ({
    getOwnLocalArtwork: mockGetOwnLocalArtwork,
}));
vi.mock('../../../../database/queries/stage-state.queries.js', () => ({
    getStageAttempt: mockGetStageAttempt,
}));
vi.mock('../../../../database/queries/image-candidates.queries.js', () => ({
    getLocalFallbackImageCandidate: mockGetLocalFallbackImageCandidate,
    getSelectedImageCandidate: mockGetSelectedImageCandidate,
}));
vi.mock('../../../../services/media-image-storage.service.js', () => ({
    materializeProviderArtwork: mockMaterializeProviderArtwork,
    resolveArtworkWritePath: vi.fn(),
    buildSeasonArtworkFileNameResolver: vi.fn(),
}));

import {
    providerArtworkLogoTask,
    providerArtworkSeasonPosterTask,
    providerArtworkThumbTask,
} from '../provider-artwork-backfill.js';

function makeCtx(input: { mediaItemId: string; dryRun?: boolean }) {
    return {
        signal: { aborted: false },
        input,
        sql: {} as never,
        logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
    } as never;
}

describe('provider-artwork-backfill: retry disposition', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        configState.PROVIDER_ARTWORK_BACKFILL_ENABLED = true;
        configState.PROVIDER_ARTWORK_MIN_FREE_GB = 0;
        configState.PROVIDER_ARTWORK_MAX_ITEMS_PER_HOUR = 2000;
        configState.TMDB_API_KEY = 'test-key';
        mockPeekBudget.mockResolvedValue(0);
        mockCheckHeadroom.mockResolvedValue({ ok: true, volumes: [] });
        mockConsumeBudget.mockResolvedValue(true);
        mockGetOwnLocalArtwork.mockResolvedValue(null);
        mockGetStageAttempt.mockResolvedValue(0);
        mockGetLocalFallbackImageCandidate.mockResolvedValue(null);
        mockGetSelectedImageCandidate.mockResolvedValue({
            provider: 'tmdb',
            chosen_by: 'auto',
            locked: false,
            file_path: null,
        });
        mockGetWinningProviderArtworkPath.mockResolvedValue({
            provider: 'tmdb',
            path: '/umNJYUzgeOilCwFzp341ysKBgL8.svg',
        });
    });

    describe('Lane A — refused payload vs transport failure', () => {
        it('treats a refused payload as terminal: completes without throwing', async () => {
            mockMaterializeProviderArtwork.mockResolvedValue({
                materialized: false,
                reason: 'unsupported-content-type',
            });

            const result = await providerArtworkLogoTask.execute(
                makeCtx({ mediaItemId: 'item-svg' }),
            );

            expect(result).toMatchObject({
                success: true,
                itemsProcessed: 0,
                result: { materialized: false, reason: 'unsupported-content-type' },
            });
        });

        it('still retries a genuine transport failure', async () => {
            mockMaterializeProviderArtwork.mockResolvedValue({
                materialized: false,
                reason: 'fetch-failed',
            });

            await expect(
                providerArtworkLogoTask.execute(makeCtx({ mediaItemId: 'item-timeout' })),
            ).rejects.toMatchObject({ kind: 'transient' });
        });

        it('still retries an unresolvable write path (an operator CAN fix that)', async () => {
            mockMaterializeProviderArtwork.mockResolvedValue({
                materialized: false,
                reason: 'write-path-failed',
            });

            await expect(
                providerArtworkLogoTask.execute(makeCtx({ mediaItemId: 'item-ro-mount' })),
            ).rejects.toMatchObject({ kind: 'transient' });
        });
    });

    // prod 2026-12-18: TMDB withdrew four Ted Lasso stills (CDN 403). Each episode
    // had its own extracted frame, yet the stage dead-lettered into a critical alert.
    describe('Lane A — provider copy unreachable while a local picture exists', () => {
        const localFrame = {
            id: 'frame-1',
            provider: 'frame-extract',
            file_path: '/data/series/Show/Season 04/ep-thumb.jpg',
        };

        beforeEach(() => {
            mockGetWinningProviderArtworkPath.mockResolvedValue({
                provider: 'tmdb',
                path: '/6FuGBZrNxkn3nsAG5Fg5whBxCsL.jpg',
            });
            mockMaterializeProviderArtwork.mockResolvedValue({
                materialized: false,
                reason: 'fetch-failed',
            });
        });

        it('completes as a decision on the last attempt when a local picture exists', async () => {
            mockGetStageAttempt.mockResolvedValue(29);
            mockGetLocalFallbackImageCandidate.mockResolvedValue(localFrame);

            const result = await providerArtworkThumbTask.execute(
                makeCtx({ mediaItemId: 'ep-withdrawn' }),
            );

            expect(result).toMatchObject({
                success: true,
                itemsProcessed: 0,
                result: { materialized: false, reason: 'provider-unreachable-local-fallback' },
            });
            expect(mockGetStageAttempt).toHaveBeenCalledWith(
                expect.anything(),
                'ep-withdrawn',
                'provider-artwork-thumb',
            );
            expect(mockGetLocalFallbackImageCandidate).toHaveBeenCalledWith(
                expect.anything(),
                'ep-withdrawn',
                'thumb',
            );
        });

        it('keeps retrying before the last attempt, so an outage does not lose the provider picture', async () => {
            mockGetStageAttempt.mockResolvedValue(28);
            mockGetLocalFallbackImageCandidate.mockResolvedValue(localFrame);

            await expect(
                providerArtworkThumbTask.execute(makeCtx({ mediaItemId: 'ep-outage' })),
            ).rejects.toMatchObject({ kind: 'transient' });
        });

        it('still dead-letters on the last attempt when there is no local picture', async () => {
            mockGetStageAttempt.mockResolvedValue(29);

            await expect(
                providerArtworkThumbTask.execute(makeCtx({ mediaItemId: 'ep-nothing' })),
            ).rejects.toMatchObject({ kind: 'transient' });
        });

        it('still dead-letters when an admin locked the withdrawn picture', async () => {
            // The proxy serves a locked choice as chosen, so viewers see the placeholder.
            mockGetStageAttempt.mockResolvedValue(29);
            mockGetLocalFallbackImageCandidate.mockResolvedValue(localFrame);
            mockGetSelectedImageCandidate.mockResolvedValue({
                provider: 'tmdb',
                chosen_by: 'admin',
                locked: true,
                file_path: null,
            });

            await expect(
                providerArtworkThumbTask.execute(makeCtx({ mediaItemId: 'ep-locked' })),
            ).rejects.toMatchObject({ kind: 'transient' });
        });

        it('does not hide a write failure an operator can fix', async () => {
            mockGetStageAttempt.mockResolvedValue(29);
            mockGetLocalFallbackImageCandidate.mockResolvedValue(localFrame);
            mockMaterializeProviderArtwork.mockResolvedValue({
                materialized: false,
                reason: 'write-path-failed',
            });

            await expect(
                providerArtworkThumbTask.execute(makeCtx({ mediaItemId: 'ep-ro-mount' })),
            ).rejects.toMatchObject({ kind: 'transient' });
        });
    });

    describe('Lane B — a season failing the gate must not feed the circuit breaker', () => {
        it('throws kind "permanent", never "transient"', async () => {
            mockGetSeasonBackfillTarget.mockResolvedValue(null);

            const err = await providerArtworkSeasonPosterTask
                .execute(makeCtx({ mediaItemId: 'season-no-files' }))
                .then(
                    () => null,
                    (e: unknown) => e,
                );

            expect(err).toBeInstanceOf(TaskError);
            // 'transient' here is what opened the prod circuit — only
            // transient/fatal failures count toward consecutive_failures.
            expect((err as TaskError).kind).toBe('permanent');
        });

        it('does not blame a missing tmdb parent for every gate failure', async () => {
            mockGetSeasonBackfillTarget.mockResolvedValue(null);

            const err = await providerArtworkSeasonPosterTask
                .execute(makeCtx({ mediaItemId: 'season-no-files' }))
                .then(
                    () => null,
                    (e: unknown) => e,
                );

            // The old message named one cause ("no tmdb-identified tv parent") and
            // sent an operator hunting for a missing provider id when the real
            // cause was has_files = false.
            const message = (err as Error).message;
            expect(message).toContain('season-no-files');
            expect(message).toContain('has_files');
        });
    });
});

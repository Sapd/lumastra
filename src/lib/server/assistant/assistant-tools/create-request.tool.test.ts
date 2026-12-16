// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Unit tests for the `create_request` WRITE tool.
 *
 * The tool never submits: it checks everything that could refuse the request
 * and stores a pending action. These tests are designed to make one thing
 * impossible: a submission caused by anything the model does. The submission
 * itself (dedupe, quota, request-manager outcomes) is covered in
 * `action-executors.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { toUserId } from '$lib/shared/user-id.js';
import type { AssistantToolContext } from './types.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';

vi.mock('../../database/queries/assistant-rag.queries.js', () => ({
    searchMediaByTitle: vi.fn(),
}));
vi.mock('../../database/queries/media-lookup.queries.js', () => ({
    getExternalIdsByMediaId: vi.fn(),
}));
vi.mock('$lib/server/services/request-manager.service.js', () => ({
    requestManager: {
        canRequest: vi.fn(() => true),
        findExistingRequest: vi.fn(async () => null),
        getRemainingQuota: vi.fn(async () => null),
        createRequest: vi.fn(),
    },
}));
vi.mock('$lib/server/middleware/valkey-rate-limit.js', () => ({
    // peek is the dedupe GATE; checkRateLimit only consumes the token, and only
    // after something was actually submitted.
    peekRateLimit: vi.fn(),
    checkRateLimit: vi.fn(),
}));

vi.mock('../pending-actions.js', () => ({ proposePendingAction: vi.fn() }));

/**
 * `checkRateLimit` doubles as the per-title duplicate guard here. Its result
 * type is not exported, so it is derived rather than restated.
 */
type RateLimitResult = Awaited<ReturnType<typeof checkRateLimit>>;

const rateLimit = (allowed: boolean): RateLimitResult => ({
    allowed,
    resetAt: 0,
    remaining: allowed ? 1 : 0,
    total: 1,
});

import { searchMediaByTitle } from '../../database/queries/assistant-rag.queries.js';
import { getExternalIdsByMediaId } from '../../database/queries/media-lookup.queries.js';
import { requestManager } from '$lib/server/services/request-manager.service.js';
import { checkRateLimit, peekRateLimit } from '$lib/server/middleware/valkey-rate-limit.js';
import { createRequestTool } from './create-request.tool.js';
import { createRequestMergedArgsSchema } from '../../../schemas/assistant-merged-tools.js';
import { proposePendingAction } from '../pending-actions.js';
import { assistantTestUser } from './test-context.js';

const ALICE = toUserId('a1ce0000-0000-4000-a000-000000000000');

function makeCtx(over: Partial<AssistantToolContext> = {}): AssistantToolContext {
    return {
        sql: {} as never,
        userId: ALICE,
        userIsAdmin: false,
        user: assistantTestUser({ hasRequestPermission: true }),
        writesAllowed: true,
        accessCtx: {
            username: 'alice',
            deniedGroupIds: null,
            ageRating: null,
            liveTvAllowed: true,
            showUnavailableMedia: true,
        },
        embedQuery: async () => '[0]',
        ...over,
    };
}

const ghost = {
    media_id: '66666666-6666-4666-8666-666666666666',
    primary_ext_id: '693134',
    title: 'Dawn: Part Two',
    media_type: 'movie',
    release_date: '2024-01-01',
    is_available: false,
    can_request: true,
} as AssistantMovieRow;

function body(res: { summaryForModel: string }): Record<string, unknown> {
    return JSON.parse(res.summaryForModel);
}

describe('createRequestTool', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(requestManager.canRequest).mockReturnValue(true);
        vi.mocked(requestManager.findExistingRequest).mockResolvedValue(null);
        vi.mocked(requestManager.getRemainingQuota).mockResolvedValue(null);
        vi.mocked(peekRateLimit).mockResolvedValue(rateLimit(true));
        vi.mocked(checkRateLimit).mockResolvedValue(rateLimit(true));
        vi.mocked(searchMediaByTitle).mockResolvedValue([ghost]);
        vi.mocked(getExternalIdsByMediaId).mockResolvedValue([
            { provider: 'tmdb', external_id: '693134' },
        ] as never);
        vi.mocked(proposePendingAction).mockImplementation(
            async (userId, kind, payload, summary) => ({
                id: 'action-1',
                userId,
                kind,
                payload,
                summary,
                createdAt: 1_000,
                expiresAt: 301_000,
            }),
        );
    });

    it('has no confirmed flag and rejects a model-supplied mediaId', () => {
        expect(createRequestMergedArgsSchema.safeParse({ title: 'Dawn: Part Two' }).success).toBe(
            true,
        );
        expect(
            createRequestMergedArgsSchema.safeParse({ title: 'Dawn: Part Two', confirmed: true })
                .success,
        ).toBe(false);
        expect(
            createRequestMergedArgsSchema.safeParse({
                title: 'Dawn: Part Two',
                mediaId: ghost.media_id,
            }).success,
        ).toBe(false);
        expect(createRequestTool.writeClass).toBe('confirmed');
    });

    it('submits NOTHING, proposes the resolved title and tells the model nothing happened', async () => {
        const ctx = makeCtx();
        const res = await createRequestTool.execute({ title: 'Dawn: Part Two' }, ctx);
        const b = body(res);

        expect(requestManager.createRequest).not.toHaveBeenCalled();
        expect(b.ok).toBe(false);
        expect(b.reason).toBe('awaiting_user_confirmation');
        expect(b.title).toBe('Dawn: Part Two');
        expect(b.year).toBe(2024);
        expect(String(b.note)).toContain('NOTHING was requested');
        expect(String(b.note)).toContain('only their click runs it');

        expect(proposePendingAction).toHaveBeenCalledWith(
            ctx.user.userId,
            'create_request',
            { item: { mediaId: ghost.media_id, mediaType: 'movie', title: 'Dawn: Part Two' } },
            'Request Dawn: Part Two (2024)',
        );
        expect(res.ui).toEqual([
            {
                type: 'pending_action',
                id: 'action-1',
                kind: 'create_request',
                summary: 'Request Dawn: Part Two (2024)',
                display: { titles: ['Dawn: Part Two (2024)'] },
                expiresAt: 301_000,
            },
        ]);
    });

    // The former confirm-gate tests: no sequence of calls the MODEL can make
    // ever submits. There is no second call that would.
    it('never submits, however often and in whatever turn or round it is called', async () => {
        for (const over of [
            {},
            { invocationId: 'turn-1' },
            { invocationId: 'turn-2' },
            { confirmRequired: true },
            { confirmRequired: false, invocationId: 'turn-3' },
        ]) {
            await createRequestTool.execute({ title: 'Dawn: Part Two' }, makeCtx(over));
            await createRequestTool.execute(
                { title: 'Dawn: Part Two', confirmed: true } as never,
                makeCtx(over),
            );
        }
        expect(requestManager.createRequest).not.toHaveBeenCalled();
        expect(checkRateLimit).not.toHaveBeenCalled();
    });

    it('reports a plain failure, and no card, when the action cannot be stored', async () => {
        vi.mocked(proposePendingAction).mockResolvedValue(null);
        const res = await createRequestTool.execute({ title: 'Dawn: Part Two' }, makeCtx());
        expect(body(res)).toMatchObject({ ok: false, reason: 'failed' });
        expect(res.ui).toBeUndefined();
    });

    it('reports an existing request instead of proposing a duplicate', async () => {
        vi.mocked(requestManager.findExistingRequest).mockResolvedValue({
            requestId: 7,
            status: 'pending',
        });
        const res = await createRequestTool.execute({ title: 'Dawn: Part Two' }, makeCtx());
        expect(body(res)).toMatchObject({ ok: true, action: 'noop', alreadyRequested: true });
        expect(proposePendingAction).not.toHaveBeenCalled();
    });

    it('refuses a title that is already in the library', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([{ ...ghost, is_available: true }]);
        const res = await createRequestTool.execute({ title: 'Dawn: Part Two' }, makeCtx());
        expect(body(res).reason).toBe('already_available');
        expect(proposePendingAction).not.toHaveBeenCalled();
    });

    it('refuses a title that cannot be requested', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([{ ...ghost, can_request: false }]);
        const res = await createRequestTool.execute({ title: 'Dawn: Part Two' }, makeCtx());
        expect(body(res).reason).toBe('not_requestable');
        expect(proposePendingAction).not.toHaveBeenCalled();
    });

    it('refuses a title with no resolvable provider id', async () => {
        vi.mocked(getExternalIdsByMediaId).mockResolvedValue([] as never);
        const res = await createRequestTool.execute({ title: 'Dawn: Part Two' }, makeCtx());
        expect(body(res).reason).toBe('no_tmdb_id');
        expect(proposePendingAction).not.toHaveBeenCalled();
    });

    it('shows the remaining quota with the proposal', async () => {
        vi.mocked(requestManager.getRemainingQuota).mockResolvedValue({
            limit: 5,
            used: 4,
            remaining: 1,
            days: 7,
        });
        const res = await createRequestTool.execute({ title: 'Dawn: Part Two' }, makeCtx());
        expect(body(res).quota).toEqual({ limit: 5, used: 4, remaining: 1, days: 7 });
    });

    it('refuses a caller without request permission', async () => {
        vi.mocked(requestManager.canRequest).mockReturnValue(false);
        const res = await createRequestTool.execute({ title: 'Dawn: Part Two' }, makeCtx());
        expect(body(res).reason).toBe('not_permitted');
        expect(proposePendingAction).not.toHaveBeenCalled();
    });

    it('refuses when this run may not write', async () => {
        const res = await createRequestTool.execute(
            { title: 'Dawn: Part Two' },
            makeCtx({ writesAllowed: false }),
        );
        expect(body(res).reason).toBe('not_allowed');
        expect(searchMediaByTitle).not.toHaveBeenCalled();
    });

    it('never reveals whether an inaccessible title exists', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([]);
        const res = await createRequestTool.execute({ title: 'Hidden Film' }, makeCtx());
        expect(body(res).reason).toBe('not_found');
        expect(proposePendingAction).not.toHaveBeenCalled();
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What runs when the user clicks Confirm or Undo.
 *
 * The point of these tests: a stored action is only "what the user was shown".
 * Access, permission and validity are decided again at the click, for the user
 * of THAT request, through the same services the rest of the app uses. The
 * request-submission cases are carried over from the former
 * `create_request(confirmed: true)` tests.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import type postgres from 'postgres';

vi.mock('$lib/server/config', () => ({ config: { FEATURE_DEVICE_AUTH: true } }));
vi.mock('$lib/server/services/watchlist-manager.service.js', () => ({
    watchlistManager: { addItem: vi.fn(), removeItem: vi.fn() },
}));
vi.mock('$lib/server/services/watched-state-ops.js', () => ({
    markWatchedOp: vi.fn(),
    markUnwatchedOp: vi.fn(),
}));
vi.mock('$lib/server/services/rating-manager.service.js', () => ({
    ratingManager: { recordRating: vi.fn(), clearRating: vi.fn() },
}));
vi.mock('$lib/server/services/request-manager.service.js', () => ({
    requestManager: { canRequest: vi.fn(), createRequest: vi.fn() },
}));
vi.mock('$lib/server/middleware/media-access.js', () => ({ checkMediaAccess: vi.fn() }));
vi.mock('$lib/server/middleware/valkey-rate-limit.js', () => ({
    peekRateLimit: vi.fn(),
    checkRateLimit: vi.fn(),
}));
vi.mock('$lib/server/api/defs/devices/device-command-send.js', () => ({
    sendDeviceCommandForEvent: vi.fn(),
}));
vi.mock('./assistant-tools/create-request.tool.js', () => ({
    readResolvableExternalIds: vi.fn(),
}));
vi.mock('$lib/server/utils/logger', () => ({
    Logger: { for: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) },
}));

import { config } from '$lib/server/config';
import { sendDeviceCommandForEvent } from '$lib/server/api/defs/devices/device-command-send.js';
import { checkMediaAccess } from '$lib/server/middleware/media-access.js';
import { checkRateLimit, peekRateLimit } from '$lib/server/middleware/valkey-rate-limit.js';
import { ratingManager } from '$lib/server/services/rating-manager.service.js';
import { requestManager } from '$lib/server/services/request-manager.service.js';
import { markUnwatchedOp, markWatchedOp } from '$lib/server/services/watched-state-ops.js';
import { watchlistManager } from '$lib/server/services/watchlist-manager.service.js';
import { readResolvableExternalIds } from './assistant-tools/create-request.tool.js';
import { assistantTestUser } from './assistant-tools/test-context.js';
import { executePendingAction } from './action-executors.js';
import type { PendingAction, PendingActionKind } from './pending-actions.js';

/** Same `name` the services throw; the executors match on it, not on the class. */
class MediaAccessDeniedError extends Error {
    override name = 'MediaAccessDeniedError';
}

const user = assistantTestUser({ hasRequestPermission: true });
const event = { locals: { user } } as unknown as RequestEvent;
const deps = { user, sql: {} as postgres.Sql, event };
const item = (n = 1) => ({
    mediaId: `${n}1111111-1111-4111-8111-111111111111`,
    mediaType: 'movie' as const,
    title: `Film ${n}`,
});
const action = (kind: PendingActionKind, payload: unknown): PendingAction => ({
    id: 'a',
    userId: String(user.userId),
    kind,
    payload,
    summary: 's',
    createdAt: 0,
    expiresAt: Date.now() + 1000,
});
const allowed = { allowed: true, resetAt: 0, remaining: 1, total: 1 };

beforeEach(() => {
    vi.clearAllMocks();
    (config as { FEATURE_DEVICE_AUTH: boolean }).FEATURE_DEVICE_AUTH = true;
    vi.mocked(watchlistManager.addItem).mockResolvedValue({
        saved: true,
        alreadyPresent: false,
        mediaId: 'x',
    });
    vi.mocked(watchlistManager.removeItem).mockResolvedValue({ removed: true, mediaId: 'x' });
    vi.mocked(markWatchedOp).mockResolvedValue({ kind: 'ok' } as never);
    vi.mocked(markUnwatchedOp).mockResolvedValue({ kind: 'ok' } as never);
    vi.mocked(ratingManager.recordRating).mockResolvedValue({ wasNewRating: true } as never);
    vi.mocked(ratingManager.clearRating).mockResolvedValue({ cleared: true } as never);
    vi.mocked(requestManager.canRequest).mockReturnValue(true);
    vi.mocked(requestManager.createRequest).mockResolvedValue({
        kind: 'created',
        requestId: 7,
    } as never);
    vi.mocked(checkMediaAccess).mockResolvedValue(true);
    vi.mocked(peekRateLimit).mockResolvedValue(allowed);
    vi.mocked(checkRateLimit).mockResolvedValue(allowed);
    vi.mocked(readResolvableExternalIds).mockResolvedValue({ tmdb: '693134' });
    vi.mocked(sendDeviceCommandForEvent).mockResolvedValue(new Response('{}', { status: 202 }));
});

describe('watchlist', () => {
    it('adds every stored title for the confirming user, by internal id', async () => {
        const outcome = await executePendingAction(
            action('watchlist', { op: 'add', items: [item(1), item(2)] }),
            deps,
        );
        expect(outcome).toMatchObject({ ok: true, code: 'done' });
        expect(watchlistManager.addItem).toHaveBeenCalledTimes(2);
        const params = vi.mocked(watchlistManager.addItem).mock.calls[0][0];
        expect(params.user).toBe(user);
        expect(params.userId).toBe(user.userId);
        expect(params.externalIds).toEqual({ internal: item(1).mediaId });
    });

    it('acts for the user of the request, not for the user id stored in the action', async () => {
        const stored = {
            ...action('watchlist', { op: 'add', items: [item()] }),
            userId: 'someone-else',
        };
        await executePendingAction(stored, deps);
        expect(vi.mocked(watchlistManager.addItem).mock.calls[0][0].userId).toBe(user.userId);
    });

    it('refuses a title the user lost access to since the proposal', async () => {
        vi.mocked(watchlistManager.addItem).mockRejectedValue(new MediaAccessDeniedError('x'));
        const outcome = await executePendingAction(
            action('watchlist', { op: 'add', items: [item()] }),
            deps,
        );
        expect(outcome).toMatchObject({ ok: false, code: 'not_found' });
    });

    it('reports a partial result when only some titles are still accessible', async () => {
        vi.mocked(watchlistManager.addItem)
            .mockResolvedValueOnce({ saved: true, alreadyPresent: false, mediaId: 'x' })
            .mockRejectedValueOnce(new MediaAccessDeniedError('x'));
        const outcome = await executePendingAction(
            action('watchlist', { op: 'add', items: [item(1), item(2)] }),
            deps,
        );
        expect(outcome).toMatchObject({ ok: true, code: 'partial' });
    });

    it('removes (Undo of an add)', async () => {
        const outcome = await executePendingAction(
            action('watchlist', { op: 'remove', items: [item()] }),
            deps,
        );
        expect(outcome.ok).toBe(true);
        expect(watchlistManager.removeItem).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['an unknown op', { op: 'purge', items: [item()] }],
        ['no items', { op: 'add', items: [] }],
        ['too many items', { op: 'add', items: Array.from({ length: 21 }, (_, i) => item(i)) }],
        ['an extra field', { op: 'add', items: [item()], userId: 'x' }],
        ['an item with a provider id', { op: 'add', items: [{ ...item(), tmdb: '1' }] }],
        ['null', null],
    ])('rejects a payload with %s and writes nothing', async (_label, payload) => {
        const outcome = await executePendingAction(action('watchlist', payload), deps);
        expect(outcome).toMatchObject({ ok: false, code: 'invalid' });
        expect(watchlistManager.addItem).not.toHaveBeenCalled();
        expect(watchlistManager.removeItem).not.toHaveBeenCalled();
    });
});

describe('mark_watched and set_rating', () => {
    it('marks with the confirming user as principal', async () => {
        await executePendingAction(
            action('mark_watched', { watched: true, items: [item()] }),
            deps,
        );
        expect(markWatchedOp).toHaveBeenCalledWith(user.userId, item().mediaId, user);
        await executePendingAction(
            action('mark_watched', { watched: false, items: [item()] }),
            deps,
        );
        expect(markUnwatchedOp).toHaveBeenCalledTimes(1);
    });

    it('treats a denied title as not found', async () => {
        vi.mocked(markWatchedOp).mockResolvedValue({ kind: 'denied' } as never);
        const outcome = await executePendingAction(
            action('mark_watched', { watched: true, items: [item()] }),
            deps,
        );
        expect(outcome).toMatchObject({ ok: false, code: 'not_found' });
    });

    it('rates, clears, and bounds the rating', async () => {
        await executePendingAction(action('set_rating', { item: item(), rating: 9 }), deps);
        expect(vi.mocked(ratingManager.recordRating).mock.calls[0][0]).toMatchObject({
            rating: 9,
            user,
        });
        await executePendingAction(action('set_rating', { item: item(), rating: null }), deps);
        expect(ratingManager.clearRating).toHaveBeenCalledTimes(1);
        const bad = await executePendingAction(
            action('set_rating', { item: item(), rating: 99 }),
            deps,
        );
        expect(bad.code).toBe('invalid');
    });

    it('does not rate for an age-restricted profile', async () => {
        const restricted = assistantTestUser({ isAgeRestricted: true });
        const outcome = await executePendingAction(
            action('set_rating', { item: item(), rating: 9 }),
            {
                ...deps,
                user: restricted,
            },
        );
        expect(outcome.ok).toBe(false);
        expect(ratingManager.recordRating).not.toHaveBeenCalled();
    });
});

describe('create_request', () => {
    const request = () => action('create_request', { item: item() });

    it('submits through the request manager and never calls the title available', async () => {
        const outcome = await executePendingAction(request(), deps);
        expect(requestManager.createRequest).toHaveBeenCalledWith({
            user,
            effectiveUsername: user.username,
            rateLimitScope: 'assistant',
            externalIds: { tmdb: '693134' },
            mediaType: 'movie',
        });
        expect(outcome).toMatchObject({ ok: true, code: 'requested' });
        expect(outcome.message).toContain('not available yet');
    });

    it('consumes the dedupe token once something was actually submitted', async () => {
        await executePendingAction(request(), deps);
        expect(checkRateLimit).toHaveBeenCalledWith(
            `assistant-create-request:${user.userId}:${item().mediaId}`,
            1,
            60,
        );
    });

    it('leaves the token unspent when the submission failed', async () => {
        vi.mocked(requestManager.createRequest).mockResolvedValue({
            kind: 'create_failed',
            error: 'boom',
        } as never);
        const outcome = await executePendingAction(request(), deps);
        expect(outcome).toMatchObject({ ok: false, code: 'failed' });
        expect(outcome.message).not.toContain('boom');
        expect(checkRateLimit).not.toHaveBeenCalled();
    });

    it('does not submit twice for the same title within a minute', async () => {
        vi.mocked(peekRateLimit).mockResolvedValue({ ...allowed, allowed: false });
        const outcome = await executePendingAction(request(), deps);
        expect(outcome.code).toBe('noop');
        expect(requestManager.createRequest).not.toHaveBeenCalled();
    });

    it('refuses when the user lost request permission since the proposal', async () => {
        vi.mocked(requestManager.canRequest).mockReturnValue(false);
        const outcome = await executePendingAction(request(), deps);
        expect(outcome).toMatchObject({ ok: false, code: 'not_permitted' });
        expect(requestManager.createRequest).not.toHaveBeenCalled();
    });

    it('refuses a title the user may no longer see', async () => {
        vi.mocked(checkMediaAccess).mockResolvedValue(false);
        const outcome = await executePendingAction(request(), deps);
        expect(checkMediaAccess).toHaveBeenCalledWith(deps.sql, item().mediaId, user);
        expect(outcome).toMatchObject({ ok: false, code: 'not_found' });
        expect(requestManager.createRequest).not.toHaveBeenCalled();
    });

    it('refuses a title with no resolvable provider id', async () => {
        vi.mocked(readResolvableExternalIds).mockResolvedValue(null);
        const outcome = await executePendingAction(request(), deps);
        expect(outcome.code).toBe('unresolvable');
        expect(requestManager.createRequest).not.toHaveBeenCalled();
    });

    it('reports an exhausted quota with the numbers, and that nothing was requested', async () => {
        vi.mocked(requestManager.createRequest).mockResolvedValue({
            kind: 'quota_exceeded',
            bucket: 'movie',
            limit: 5,
            used: 5,
            days: 7,
        } as never);
        const outcome = await executePendingAction(request(), deps);
        expect(outcome).toMatchObject({ ok: false, code: 'quota_exceeded' });
        expect(outcome.message).toContain('5 of 5');
        expect(outcome.message).toContain('Nothing was requested');
    });

    it('says the title is already tracked when there was nothing left to request', async () => {
        vi.mocked(requestManager.createRequest).mockResolvedValue({
            kind: 'already_requested',
        } as never);
        const outcome = await executePendingAction(request(), deps);
        expect(outcome.code).toBe('noop');
        expect(checkRateLimit).not.toHaveBeenCalled();
    });
});

describe('play_on_device', () => {
    const play = () => action('play_on_device', { deviceSessionId: 'tv-1', item: item() });

    it('sends media.play through the device-command path with the request event', async () => {
        const outcome = await executePendingAction(play(), deps);
        expect(sendDeviceCommandForEvent).toHaveBeenCalledWith(event, 'tv-1', {
            type: 'media.play',
            args: { kind: 'movie', itemId: item().mediaId, mode: 'play', resume: true },
        });
        expect(outcome).toMatchObject({ ok: true, code: 'sent' });
    });

    it('refuses a title the user may no longer see, before anything is sent to the device', async () => {
        vi.mocked(checkMediaAccess).mockResolvedValue(false);
        const outcome = await executePendingAction(play(), deps);
        expect(checkMediaAccess).toHaveBeenCalledWith(deps.sql, item().mediaId, user);
        expect(outcome).toMatchObject({ ok: false, code: 'not_found' });
        expect(sendDeviceCommandForEvent).not.toHaveBeenCalled();
    });

    it('plays a series as "series" (continue the series)', async () => {
        await executePendingAction(
            action('play_on_device', {
                deviceSessionId: 'tv-1',
                item: { ...item(), mediaType: 'tv' },
            }),
            deps,
        );
        expect(vi.mocked(sendDeviceCommandForEvent).mock.calls[0][2].args).toMatchObject({
            kind: 'series',
        });
    });

    it('plays an episode as "episode", checking access on the episode id', async () => {
        const episodeItem = { ...item(), mediaId: 'ep-uuid', mediaType: 'episode' };
        await executePendingAction(
            action('play_on_device', { deviceSessionId: 'tv-1', item: episodeItem }),
            deps,
        );
        expect(checkMediaAccess).toHaveBeenCalledWith(deps.sql, 'ep-uuid', user);
        expect(vi.mocked(sendDeviceCommandForEvent).mock.calls[0][2].args).toMatchObject({
            kind: 'episode',
            itemId: 'ep-uuid',
        });
    });

    it.each([
        [404, 'not_found'],
        [409, 'device_unavailable'],
        [429, 'rate_limited'],
        [403, 'failed'],
        [503, 'failed'],
    ])('maps a %i from the command path to %s', async (status, code) => {
        vi.mocked(sendDeviceCommandForEvent).mockResolvedValue(new Response('{}', { status }));
        const outcome = await executePendingAction(play(), deps);
        expect(outcome).toMatchObject({ ok: false, code });
    });

    it('does nothing when device remote control was switched off', async () => {
        (config as { FEATURE_DEVICE_AUTH: boolean }).FEATURE_DEVICE_AUTH = false;
        const outcome = await executePendingAction(play(), deps);
        expect(outcome).toMatchObject({ ok: false, code: 'unavailable' });
        expect(sendDeviceCommandForEvent).not.toHaveBeenCalled();
    });

    it('rejects a payload with a command type or extra arguments', async () => {
        const outcome = await executePendingAction(
            action('play_on_device', { deviceSessionId: 'tv-1', item: item(), type: 'ui.message' }),
            deps,
        );
        expect(outcome.code).toBe('invalid');
        expect(sendDeviceCommandForEvent).not.toHaveBeenCalled();
    });
});

describe('executePendingAction', () => {
    it('never throws: an unexpected error is a failure that claims nothing', async () => {
        vi.mocked(watchlistManager.removeItem).mockRejectedValue(
            new Error('relation "x" does not exist'),
        );
        const outcome = await executePendingAction(
            action('watchlist', { op: 'remove', items: [item()] }),
            deps,
        );
        expect(outcome).toMatchObject({ ok: false, code: 'failed' });
        expect(outcome.message).not.toContain('relation');
    });

    it('refuses an unknown kind', async () => {
        const outcome = await executePendingAction(
            action('delete_account' as PendingActionKind, {}),
            deps,
        );
        expect(outcome.code).toBe('invalid');
    });
});

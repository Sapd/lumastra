// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * POST /api/assistant/actions/{id}/confirm (and /cancel).
 *
 * The one entry point where a pending assistant action can run. These tests
 * fix the order of its gate and the properties the confirm flow rests on:
 * only an interactive session of the proposing user confirms, once, while the
 * write flag is on; everything else answers without executing anything.
 *
 * The action store is a real in-memory stand-in (not a mock of
 * pending-actions.ts), so propose → confirm runs the real code path.
 *
 * NOTE: named server.test.ts, not +server.test.ts (the `+` prefix is
 * reserved for route files).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import type { UserContext } from '$lib/server/types';

const kv = new Map<string, string>();
const state = {
    valkeyReady: true,
    db: {} as object | null,
    writes: true,
    assistant: true,
    rateAllowed: true,
};
const execute = vi.fn();

vi.mock('$lib/server/cache/valkey.js', () => ({
    isCoordinationValkeyReady: () => state.valkeyReady,
    setEx: async (key: string, _s: number, value: string) => (kv.set(key, value), true),
    cacheGet: async (key: string) => kv.get(key) ?? null,
    getDel: async (key: string) => {
        const value = kv.get(key) ?? null;
        kv.delete(key);
        return value;
    },
    cacheDel: async (key: string) => (kv.delete(key) ? 1 : 0),
}));
vi.mock('$lib/server/config', () => ({
    config: {
        get FEATURE_ASSISTANT_WRITES() {
            return state.writes;
        },
    },
    features: {
        get aiAssistant() {
            return state.assistant;
        },
    },
}));
vi.mock('$lib/server/database', () => ({ getDb: () => state.db }));
vi.mock('$lib/server/middleware/valkey-rate-limit.js', () => ({
    checkRateLimit: vi.fn(async () => ({
        allowed: state.rateAllowed,
        resetAt: 0,
        remaining: 1,
        total: 20,
    })),
}));
vi.mock('$lib/server/assistant/action-executors.js', () => ({
    executePendingAction: (...args: unknown[]) => execute(...args),
}));
vi.mock('$lib/server/middleware/error-handler', () => ({
    withErrorHandler: (handler: unknown) => handler,
}));
vi.mock('$lib/server/utils/logger', () => ({
    Logger: { for: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) },
}));
vi.mock('$lib/server/utils/api-responses', () => {
    const problem = (status: number) => () => new Response(JSON.stringify({ status }), { status });
    return {
        ApiResponses: {
            unauthorized: problem(401),
            forbidden: problem(403),
            notFound: problem(404),
            rateLimited: problem(429),
            serviceUnavailable: problem(503),
        },
    };
});

import { proposePendingAction } from '$lib/server/assistant/pending-actions.js';
import { assistantTestUser } from '$lib/server/assistant/assistant-tools/test-context.js';
import { toUserId } from '$lib/shared/user-id.js';
import { POST as confirm } from './+server.js';
import { POST as cancel } from '../cancel/+server.js';

const alice = assistantTestUser();
const bob = assistantTestUser({
    userId: toUserId('b0b00000-0000-4000-a000-000000000000'),
    username: 'bob',
});

function eventFor(
    id: string,
    user: UserContext | null = alice,
    ...auth: [authMethod?: string | undefined]
): RequestEvent {
    // An explicitly passed `undefined` means "no auth method", not the default.
    const authMethod = auth.length === 0 ? 'session' : auth[0];
    return {
        params: { id },
        locals: { user, authMethod },
        request: new Request(`http://localhost/api/assistant/actions/${id}/confirm`, {
            method: 'POST',
        }),
    } as unknown as RequestEvent;
}
const call = (handler: unknown, event: RequestEvent): Promise<Response> =>
    (handler as (e: RequestEvent) => Promise<Response>)(event);

async function propose(user: UserContext = alice): Promise<string> {
    const action = await proposePendingAction(
        String(user.userId),
        'create_request',
        { item: { mediaId: 'm1', mediaType: 'movie', title: 'Dawn' } },
        'Request Dawn',
    );
    return action!.id;
}

beforeEach(() => {
    kv.clear();
    Object.assign(state, {
        valkeyReady: true,
        db: {},
        writes: true,
        assistant: true,
        rateAllowed: true,
    });
    execute.mockReset().mockResolvedValue({ ok: true, code: 'requested', message: 'Requested.' });
});

describe('POST /api/assistant/actions/{id}/confirm', () => {
    it('runs the action for the session user and returns the outcome', async () => {
        const id = await propose();
        const event = eventFor(id);
        const res = await call(confirm, event);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true, code: 'requested', message: 'Requested.' });
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(execute).toHaveBeenCalledTimes(1);
        const [action, deps] = execute.mock.calls[0];
        expect(action).toMatchObject({ id, kind: 'create_request', userId: String(alice.userId) });
        expect(deps.user).toBe(alice);
        expect(deps.event).toBe(event);
    });

    it('runs it once: a second click answers 404', async () => {
        const id = await propose();
        expect((await call(confirm, eventFor(id))).status).toBe(200);
        expect((await call(confirm, eventFor(id))).status).toBe(404);
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('runs it once when two clicks race', async () => {
        const id = await propose();
        const [a, b] = await Promise.all([
            call(confirm, eventFor(id)),
            call(confirm, eventFor(id)),
        ]);
        expect([a.status, b.status].sort()).toEqual([200, 404]);
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('does not run another user’s action, and leaves it for its owner', async () => {
        const id = await propose(alice);
        expect((await call(confirm, eventFor(id, bob))).status).toBe(404);
        expect(execute).not.toHaveBeenCalled();
        expect((await call(confirm, eventFor(id, alice))).status).toBe(200);
    });

    it('answers 401 without a user', async () => {
        const id = await propose();
        expect((await call(confirm, eventFor(id, null))).status).toBe(401);
        expect(execute).not.toHaveBeenCalled();
    });

    it.each(['pat', 'service_token', 'bearer', 'stream_token', 'jellyfin_compat_pat', undefined])(
        'refuses a non-interactive credential (%s) and keeps the action',
        async (authMethod) => {
            const id = await propose();
            expect((await call(confirm, eventFor(id, alice, authMethod))).status).toBe(403);
            expect(execute).not.toHaveBeenCalled();
            // Still there for the real session.
            expect((await call(confirm, eventFor(id))).status).toBe(200);
        },
    );

    it.each(['session', 'forward_auth', 'oidc'])('accepts an interactive %s session', async (m) => {
        const id = await propose();
        expect((await call(confirm, eventFor(id, alice, m))).status).toBe(200);
    });

    it('refuses an age-restricted profile', async () => {
        const kid = assistantTestUser({ isAgeRestricted: true, maxAgeRating: 12 });
        const id = await propose(kid);
        expect((await call(confirm, eventFor(id, kid))).status).toBe(403);
        expect(execute).not.toHaveBeenCalled();
    });

    it('answers 404 once assistant writes are switched off, even for a stored action', async () => {
        const id = await propose();
        state.writes = false;
        expect((await call(confirm, eventFor(id))).status).toBe(404);
        state.writes = true;
        state.assistant = false;
        expect((await call(confirm, eventFor(id))).status).toBe(404);
        expect(execute).not.toHaveBeenCalled();
    });

    it('answers 429 over the confirm rate limit without consuming the action', async () => {
        const id = await propose();
        state.rateAllowed = false;
        expect((await call(confirm, eventFor(id))).status).toBe(429);
        state.rateAllowed = true;
        expect((await call(confirm, eventFor(id))).status).toBe(200);
    });

    it('answers 503 when the action store or the database is unavailable', async () => {
        const id = await propose();
        state.valkeyReady = false;
        expect((await call(confirm, eventFor(id))).status).toBe(503);
        state.valkeyReady = true;
        state.db = null;
        expect((await call(confirm, eventFor(id))).status).toBe(503);
        expect(execute).not.toHaveBeenCalled();
    });

    it.each(['nope', '../x', '', '00000000-0000-4000-8000-000000000000'])(
        'answers 404 for an unknown or malformed id (%s)',
        async (id) => {
            expect((await call(confirm, eventFor(id))).status).toBe(404);
            expect(execute).not.toHaveBeenCalled();
        },
    );

    it('still returns 200 with ok:false when the executor refuses', async () => {
        execute.mockResolvedValue({ ok: false, code: 'not_found', message: 'Gone.' });
        const id = await propose();
        const res = await call(confirm, eventFor(id));
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ ok: false, code: 'not_found' });
    });
});

describe('POST /api/assistant/actions/{id}/cancel', () => {
    it('drops the action so it can no longer be confirmed', async () => {
        const id = await propose();
        const res = await call(cancel, eventFor(id));
        expect(await res.json()).toEqual({ cancelled: true });
        expect((await call(confirm, eventFor(id))).status).toBe(404);
        expect(execute).not.toHaveBeenCalled();
    });

    it('cannot drop another user’s action and applies the same gate', async () => {
        const id = await propose(alice);
        expect(await (await call(cancel, eventFor(id, bob))).json()).toEqual({ cancelled: false });
        expect((await call(cancel, eventFor(id, alice, 'pat'))).status).toBe(403);
        expect((await call(cancel, eventFor(id, null))).status).toBe(401);
        expect((await call(confirm, eventFor(id))).status).toBe(200);
    });
});

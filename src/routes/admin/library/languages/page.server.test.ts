// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Admin → Library → Language report is served only to a full admin with FEATURE_ARR_ADMIN_TOOLS on.
 * The page load decides this itself: the /admin layout load is not a gate.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const flag = vi.hoisted(() => ({ on: true }));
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

const { load } = await import('./+page.server.js');

const { buildPrincipal } = await import('$lib/server/api/principal.js');
const { toUserId } = await import('$lib/shared/user-id.js');
const USER_ID = toUserId('00000000-0000-0000-0000-0000000000a1');

type Kind = 'admin' | 'moderator' | 'user' | 'scoped-pat' | 'none';

function locals(kind: Kind) {
    if (kind === 'none') return { principal: null, user: null };
    const principal =
        kind === 'scoped-pat'
            ? buildPrincipal({
                  kind: 'pat',
                  userId: USER_ID,
                  username: 'token-owner',
                  userGroups: ['admins'],
                  tokenScopes: ['read'],
                  ownerIsAdmin: true,
              })
            : buildPrincipal({
                  kind: 'session',
                  userId: USER_ID,
                  username: kind,
                  userGroups: kind === 'admin' ? ['admins'] : kind === 'moderator' ? ['moderators'] : [],
                  sessionIsAdmin: kind === 'admin',
              });
    return { principal, user: { userId: USER_ID, username: kind, isModerator: kind === 'moderator' } };
}

function run(kind: Kind) {
    return Promise.resolve().then(() =>
        (load as (e: unknown) => unknown)({ locals: locals(kind) }),
    );
}

beforeEach(() => {
    flag.on = true;
});

describe('/admin/library/languages page load', () => {
    it.each(['moderator', 'user', 'scoped-pat', 'none'] as const)('redirects a %s away', async (kind) => {
        await expect(run(kind)).rejects.toMatchObject({ status: 303 });
    });

    it('answers 404 to an admin while the flag is off', async () => {
        flag.on = false;
        await expect(run('admin')).rejects.toMatchObject({ status: 404 });
    });

    it('loads for an admin with the flag on', async () => {
        await expect(run('admin')).resolves.toEqual({});
    });
});

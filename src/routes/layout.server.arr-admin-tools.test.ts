// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Root layout data for the admin *arr tools: `arrAdminTools` is true only for a
 * full admin while FEATURE_ARR_ADMIN_TOOLS is on, and `requestUrl` is the
 * effective Seerr URL, only ever a plain http(s) URL.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const cfg = vi.hoisted((): Record<string, unknown> => ({
    ARR_MANAGER_GROUPS: [],
    APP_NAME: 'Lumastra',
    APP_DESCRIPTION: 'Media Dashboard',
    FEATURE_ARR_ADMIN_TOOLS: true,
    PUBLIC_REQUESTURL: '',
}));

vi.mock('$lib/server/config', () => ({
    config: new Proxy({} as Record<string, unknown>, { get: (_t, key) => cfg[key as string] }),
    features: {},
    BACKEND_ONLY_FEATURES: new Set<string>(),
}));
vi.mock('$lib/server/config/domains/ai.js', () => ({
    getAiConfig: () => ({
        assistantName: 'A',
        assistantAvatar: '',
        assistantPersona: '',
        assistantDailyLimitUser: 1,
        assistantDailyLimitAdmin: 1,
    }),
}));
vi.mock('$lib/server/config/config.service.js', () => ({
    get: () => [],
}));
vi.mock('$lib/server/operation-mode.js', () => ({
    operationMode: { getClientState: () => ({}), getState: () => ({}) },
}));
vi.mock('$lib/server/database/connection.js', () => ({ getDb: () => ({}) }));
vi.mock('$lib/server/database/queries/library-types.queries.js', () => ({
    getActiveNonEntertainmentLibraries: vi.fn(async () => []),
    getActiveLibraryTypes: vi.fn(async () => ['music', 'movie']),
}));
vi.mock('$lib/server/database/queries/builders/media-access-boundary.js', () => ({
    boundaryCacheKey: () => 'k',
    denyAllAccess: () => ({}),
}));
vi.mock('$lib/server/utils/search-access-context.js', () => ({
    buildSearchAccessContext: vi.fn(async () => ({})),
    searchAccessBoundary: () => ({}),
}));
vi.mock('$lib/server/auth.js', () => ({ isAdminOrArrManager: () => false }));
vi.mock('$lib/server/database/queries/user-preferences.queries.js', () => ({
    loadFeedPrefsForUser: vi.fn(async () => ({})),
}));
vi.mock('$lib/server/services/music/radio-configured.service.js', () => ({
    isRadioConfigured: vi.fn(async () => false),
}));
vi.mock('$lib/server/theme/enabled-themes.js', () => ({
    getEnabledThemes: vi.fn(() => []),
    resolveActiveThemeId: () => 'default',
}));
vi.mock('$lib/server/plugins/runtime/widget-metadata.js', () => ({
    listPluginWidgets: vi.fn(() => [{ id: 'plugin:shoutbox:main', title: 'Shoutbox' }]),
    // Real listPluginNavEntries is SYNCHRONOUS (returns PluginNavEntry[]
    // directly, not a Promise) — an `async` mock here used to be harmless
    // because the load never awaited or iterated it, but +layout.server.ts
    // now `.map()`s over `pluginNavEntries` to collect icon names for
    // `navIcons` (see resolve-nav-icons.ts), which throws on a Promise.
    listPluginNavEntries: vi.fn(() => []),
}));

vi.mock('$lib/server/services/metadata-attributions.service.js', () => ({
    getConfiguredMetadataAttributions: vi.fn(async () => ['tmdb', 'discogs']),
}));

const { load } = await import('./+layout.server.js');

type Role = 'admin' | 'moderator' | 'user' | 'anonymous';

async function runLoad(role: Role): Promise<Record<string, unknown>> {
    const user =
        role === 'anonymous'
            ? undefined
            : { userId: 'u1', username: role, isModerator: role === 'moderator' };
    const principal =
        role === 'anonymous' ? undefined : { isAdmin: role === 'admin', username: role };
    return (await load({
        locals: { user, principal },
        cookies: { get: () => undefined },
    } as never)) as Record<string, unknown>;
}

beforeEach(() => {
    cfg.FEATURE_ARR_ADMIN_TOOLS = true;
    cfg.PUBLIC_REQUESTURL = '';
});

describe('root layout — arrAdminTools', () => {
    it('is true for a full admin with the flag on', async () => {
        expect((await runLoad('admin')).arrAdminTools).toBe(true);
    });

    it.each(['moderator', 'user', 'anonymous'] as const)('is false for %s', async (role) => {
        expect((await runLoad(role)).arrAdminTools).toBe(false);
    });

    it('is false for an admin while the flag is off', async () => {
        cfg.FEATURE_ARR_ADMIN_TOOLS = false;
        expect((await runLoad('admin')).arrAdminTools).toBe(false);
    });
});

describe('root layout — requestUrl', () => {
    it('serves the configured URL without a trailing slash, to everyone', async () => {
        cfg.PUBLIC_REQUESTURL = 'https://seerr.admin-set.test/';
        expect((await runLoad('user')).requestUrl).toBe('https://seerr.admin-set.test');
        expect((await runLoad('anonymous')).requestUrl).toBe('https://seerr.admin-set.test');
    });

    it.each(['', '//evil.example', 'javascript:alert(1)'])(
        'serves an empty string for %j',
        async (value) => {
            cfg.PUBLIC_REQUESTURL = value;
            expect((await runLoad('user')).requestUrl).toBe('');
        },
    );
});

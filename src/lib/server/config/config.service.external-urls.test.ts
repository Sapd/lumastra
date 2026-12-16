// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Precedence of the external-URL settings: a value saved in settings.json is
 * used, an environment variable beats it and locks the field (isEnvOverridden).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => ({ json: {} as Record<string, unknown> }));

vi.mock('fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs')>();
    return {
        ...actual,
        existsSync: vi.fn(() => true),
        readFileSync: vi.fn(() => JSON.stringify(files.json)),
    };
});
vi.mock('fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs/promises')>();
    return {
        ...actual,
        readFile: vi.fn(async () => JSON.stringify(files.json)),
        writeFile: vi.fn().mockResolvedValue(undefined),
        // settings.json is written to a temp file and renamed into place.
        rename: vi.fn().mockResolvedValue(undefined),
        mkdir: vi.fn().mockResolvedValue(undefined),
    };
});
// No SvelteKit runtime here: getEnvVariables() falls back to process.env —
// the path the worker process takes.
vi.mock('$env/dynamic/private', () => {
    throw new Error('not in SvelteKit');
});

import { get, initConfigServiceSync, isEnvOverridden } from './config.service.js';

const KEYS = ['PUBLIC_REQUESTURL', 'SONARR_EXTERNAL_URL', 'RADARR_EXTERNAL_URL'] as const;

afterEach(() => {
    for (const key of KEYS) delete process.env[key];
});

describe.each(KEYS)('%s: saved value vs environment', (key) => {
    it('uses the saved value, not locked, when no env var is set', () => {
        files.json = { [key]: 'https://saved.example.test' };
        initConfigServiceSync({});
        expect(get(key)).toBe('https://saved.example.test');
        expect(isEnvOverridden(key)).toBe(false);
    });

    it('lets the environment variable win and locks the field', () => {
        files.json = { [key]: 'https://saved.example.test' };
        process.env[key] = 'https://env.example.test';
        initConfigServiceSync({ [key]: 'https://env.example.test' });
        expect(get(key)).toBe('https://env.example.test');
        expect(isEnvOverridden(key)).toBe(true);
    });

    it('uses an env-only value when nothing is saved', () => {
        files.json = {};
        process.env[key] = 'https://env.example.test';
        initConfigServiceSync({ [key]: 'https://env.example.test' });
        expect(get(key)).toBe('https://env.example.test');
        expect(isEnvOverridden(key)).toBe(true);
    });
});

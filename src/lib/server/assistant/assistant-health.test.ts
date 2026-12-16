// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const ai = {
    chatProvider: 'openai' as 'openai' | 'anthropic',
    openaiChatApiKey: 'sk-test',
    openaiBaseUrl: 'https://chat.example.test/api/',
    anthropicApiKey: '',
    anthropicBaseUrl: '',
};
vi.mock('$lib/server/config/domains/ai.js', () => ({ getAiConfig: () => ai }));
const logWarn = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/utils/logger', () => ({
    Logger: { for: () => ({ info: vi.fn(), warn: logWarn, debug: vi.fn(), error: vi.fn() }) },
}));

import {
    getProviderHealth,
    probeProvider,
    providerHealthSettled,
    resetProviderHealthForTests,
} from './assistant-health.js';

function fetchReturning(status: number): typeof fetch {
    return vi.fn(async () => new Response('{}', { status })) as unknown as typeof fetch;
}

beforeEach(() => {
    resetProviderHealthForTests();
    logWarn.mockClear();
    ai.chatProvider = 'openai';
    ai.openaiChatApiKey = 'sk-test';
    ai.openaiBaseUrl = 'https://chat.example.test/api/';
    ai.anthropicApiKey = '';
});
afterEach(() => vi.useRealTimers());

describe('probeProvider', () => {
    it('asks the OpenAI-compatible endpoint for its model list, never for a completion', async () => {
        const f = fetchReturning(200);
        await expect(probeProvider(f)).resolves.toBe(true);
        const [url, init] = vi.mocked(f).mock.calls[0];
        expect(url).toBe('https://chat.example.test/api/models');
        expect((init as RequestInit).method).toBe('GET');
        expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer sk-test' });
    });

    it('uses /v1/models with the API key header for Anthropic', async () => {
        ai.chatProvider = 'anthropic';
        ai.anthropicApiKey = 'ak-test';
        const f = fetchReturning(200);
        await expect(probeProvider(f)).resolves.toBe(true);
        const [url, init] = vi.mocked(f).mock.calls[0];
        expect(url).toBe('https://api.anthropic.com/v1/models');
        expect((init as RequestInit).headers).toMatchObject({ 'x-api-key': 'ak-test' });
    });

    it('is false without a key and sends nothing', async () => {
        ai.openaiChatApiKey = '';
        const f = fetchReturning(200);
        await expect(probeProvider(f)).resolves.toBe(false);
        expect(f).not.toHaveBeenCalled();
    });

    it('is false on an error status and on a network failure', async () => {
        await expect(probeProvider(fetchReturning(500))).resolves.toBe(false);
        const failing = vi.fn(async () => {
            throw new Error('ECONNREFUSED');
        }) as unknown as typeof fetch;
        await expect(probeProvider(failing)).resolves.toBe(false);
    });
});

describe('getProviderHealth', () => {
    it('is unknown first, then ok, and probes once inside a minute', async () => {
        const f = fetchReturning(200);
        expect(getProviderHealth(1_000, f)).toBe('unknown');
        expect(getProviderHealth(1_001, f)).toBe('unknown');
        await providerHealthSettled();
        expect(getProviderHealth(Date.now() + 1_000, f)).toBe('ok');
        expect(f).toHaveBeenCalledTimes(1);
    });

    it('reports down when the provider does not answer', async () => {
        const f = fetchReturning(503);
        getProviderHealth(1_000, f);
        await providerHealthSettled();
        expect(getProviderHealth(Date.now(), f)).toBe('down');
    });

    it('returns the old verdict after a minute and refreshes in the background', async () => {
        const ok = fetchReturning(200);
        getProviderHealth(1_000, ok);
        await providerHealthSettled();
        const down = fetchReturning(500);
        const later = Date.now() + 61_000;
        expect(getProviderHealth(later, down)).toBe('ok');
        expect(down).toHaveBeenCalledTimes(1);
        await providerHealthSettled();
        expect(getProviderHealth(Date.now(), down)).toBe('down');
    });

    it('warns once when the probe has never succeeded, naming the /models requirement', async () => {
        const down = fetchReturning(404);
        let now = 1_000;
        for (let i = 0; i < 3; i++) {
            getProviderHealth(now, down);
            await providerHealthSettled();
            now = Date.now() + 61_000 * (i + 1);
        }
        expect(down).toHaveBeenCalledTimes(3);
        expect(logWarn).toHaveBeenCalledTimes(1);
        expect(String(logWarn.mock.calls[0][0])).toContain('/models');
    });

    it('does not warn about an outage of a provider that has answered before', async () => {
        getProviderHealth(1_000, fetchReturning(200));
        await providerHealthSettled();
        getProviderHealth(Date.now() + 61_000, fetchReturning(503));
        await providerHealthSettled();
        expect(logWarn).not.toHaveBeenCalled();
    });
});

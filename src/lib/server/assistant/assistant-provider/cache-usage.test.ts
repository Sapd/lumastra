// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi } from 'vitest';

vi.mock('openai', () => ({ default: class OpenAI {} }));

import { cacheUsage } from './openai-provider.js';

describe('cacheUsage (OpenAI-compatible prefix-cache counters)', () => {
    it('reads cached and created tokens as Exoscale on-demand reports them', () => {
        expect(
            cacheUsage({
                prompt_tokens: 11_000,
                prompt_tokens_details: { cached_tokens: 10_240, created_cache_tokens: 512 },
            }),
        ).toEqual({ cachedInputTokens: 10_240, cacheCreationTokens: 512 });
    });

    it('reads cached tokens alone (OpenAI)', () => {
        expect(cacheUsage({ prompt_tokens_details: { cached_tokens: 0 } })).toEqual({
            cachedInputTokens: 0,
        });
    });

    it('reports nothing when the backend reports nothing: that is not "0 cached"', () => {
        expect(cacheUsage(undefined)).toEqual({});
        expect(cacheUsage({ prompt_tokens: 10 })).toEqual({});
        expect(cacheUsage({ prompt_tokens_details: null })).toEqual({});
        expect(cacheUsage({ prompt_tokens_details: { cached_tokens: 'many' } })).toEqual({});
        expect(cacheUsage({ prompt_tokens_details: { cached_tokens: -1 } })).toEqual({});
    });
});

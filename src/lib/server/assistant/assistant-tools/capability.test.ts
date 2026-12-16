// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../config.js', () => ({
    config: { FEATURE_ASSISTANT_TOOLS: true, ASSISTANT_TOOLS_FORCE: false },
}));

import { assistantToolsEnabled, modelSupportsTools } from './capability.js';

describe('modelSupportsTools', () => {
    it.each(['Qwen4-35B-A3B', 'qwen4-35b-a3b', 'Qwen3.8-27B', 'Qwen3-Coder'])(
        'treats %s as tool-capable',
        (model) => {
            expect(modelSupportsTools(model)).toBe(true);
            // Without this a Qwen deployment silently falls back to single-shot
            // RAG and never calls a tool.
            expect(assistantToolsEnabled(model)).toBe(true);
        },
    );

    it.each(['qwen2.5-7b', 'Qwen-7B-Chat', 'my-qwen4-finetune', 'llama3.1', ''])(
        'does not guess for %s',
        (model) => {
            expect(modelSupportsTools(model)).toBe(false);
        },
    );

    it('still recognises the families listed before', () => {
        expect(modelSupportsTools('gpt-4o-mini')).toBe(true);
        expect(modelSupportsTools('claude-sonnet-4-5')).toBe(true);
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The homepage-assistant settings must stay opt-in: other operators' defaults
 * do not change when the feature ships.
 */
import { describe, it, expect } from 'vitest';
import { configSchema } from '$lib/config/schema.js';
import { config } from '$lib/server/config';

const entry = (key: string) => configSchema.find((s) => s.key === key);

describe('homepage assistant settings', () => {
    it('are off or unchanged by default', () => {
        expect(config.FEATURE_HOME_ASSISTANT).toBe(false);
        expect(config.ASSISTANT_AI_CHIPS).toBe(false);
        expect(config.FEATURE_ASSISTANT_WRITES).toBe(false);
        expect(config.ASSISTANT_MAX_TOOL_RESULTS).toBe(20);
        expect(config.ASSISTANT_MAX_ROUNDS).toBe(3);
    });

    it('have a config-UI entry with the same default', () => {
        expect(entry('FEATURE_HOME_ASSISTANT')).toMatchObject({
            type: 'boolean',
            defaultValue: false,
            section: 'ai-assistant',
            dependsOn: 'FEATURE_AI_ASSISTANT',
        });
        expect(entry('ASSISTANT_AI_CHIPS')).toMatchObject({
            type: 'boolean',
            defaultValue: false,
            section: 'ai-assistant',
            dependsOn: 'FEATURE_HOME_ASSISTANT',
        });
        // The exemption from the user budgets is stated where the operator decides.
        expect(entry('ASSISTANT_AI_CHIPS')!.description).toMatch(/NOT counted/);
        expect(entry('FEATURE_HOME_ASSISTANT')!.description).toContain('/models');
        expect(entry('ASSISTANT_MAX_TOOL_RESULTS')).toMatchObject({
            type: 'number',
            defaultValue: 20,
            section: 'ai-assistant',
            validation: { min: 1, max: 50 },
        });
        expect(entry('ASSISTANT_MAX_ROUNDS')).toMatchObject({
            type: 'number',
            defaultValue: 3,
            section: 'ai-assistant',
            validation: { min: 1, max: 8 },
        });
    });
});

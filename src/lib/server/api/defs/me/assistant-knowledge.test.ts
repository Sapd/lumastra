// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';

const getDb = vi.hoisted(() => vi.fn(() => null));
vi.mock('$lib/server/database/connection.js', () => ({ getDb }));

import { def } from './assistant-knowledge.js';
import {
    AssistantKnowledgeForgetQuerySchema,
    AssistantKnowledgePatchSchema,
} from '$lib/schemas/assistant-knowledge.js';

const event = (locals: Record<string, unknown>) => ({ locals }) as never;
const ctx = {
    surface: 'internal',
    input: { body: { enabled: false }, query: { chatHistory: true } },
} as never;

describe('assistant-knowledge contract', () => {
    it('is self-scoped: a signed-in user, no id parameter in the request contract', () => {
        expect(def.auth).toEqual({ kind: 'user' });
        expect(def.request).not.toHaveProperty('params');
        expect(Object.keys(def.handlers).sort()).toEqual(['DELETE', 'GET', 'PATCH']);
    });

    it.each(['GET', 'PATCH', 'DELETE'] as const)('%s: 401 without a user', async (method) => {
        expect((await def.handlers[method]!(event({}), ctx)).status).toBe(401);
    });

    it.each(['pat', 'service_token', 'bearer', 'device', undefined])(
        'refuses a %s credential with 403 before touching the database',
        async (authMethod) => {
            for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
                const res = await def.handlers[method]!(
                    event({ authMethod, user: { userId: 'u', username: 'alice' } }),
                    ctx,
                );
                expect(res.status).toBe(403);
            }
            expect(getDb).not.toHaveBeenCalled();
        },
    );

    it('validates the PATCH body and the forget query', () => {
        expect(AssistantKnowledgePatchSchema.safeParse({ enabled: false }).success).toBe(true);
        expect(AssistantKnowledgePatchSchema.safeParse({ restoreAll: true }).success).toBe(true);
        expect(AssistantKnowledgePatchSchema.safeParse({ restoreAll: false }).success).toBe(false);
        expect(AssistantKnowledgePatchSchema.safeParse({}).success).toBe(false);
        expect(AssistantKnowledgePatchSchema.safeParse({ hideItem: 'likes:../x' }).success).toBe(
            false,
        );
        expect(AssistantKnowledgeForgetQuerySchema.parse({ chatHistory: 'true' }).chatHistory).toBe(
            true,
        );
        expect(AssistantKnowledgeForgetQuerySchema.parse({}).chatHistory).toBe(false);
    });
});

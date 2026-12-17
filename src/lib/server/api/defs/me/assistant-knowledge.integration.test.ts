// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * /me/assistant-knowledge against a real PostgreSQL database: what the page
 * shows is what the model reads, a deletion or the off switch reaches the model
 * text at once, and one user can never see or change another user's state.
 * Example titles are invented.
 *
 * Run: npm run test:integration -- src/lib/server/api/defs/me/assistant-knowledge.integration.test.ts
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';
import { getTestDb } from '../../../../../../tests/integration/setup/test-database.js';
import {
    truncateTables,
    TEST_TABLES,
} from '../../../../../../tests/integration/helpers/cleanup.js';
import {
    ensureTestUser,
    generateTestUserId,
} from '../../../../../../tests/integration/fixtures/index.js';
import { features } from '$lib/server/config.js';
import { cacheManager, CACHE_NAMESPACES } from '$lib/server/cache/index.js';
import { toUserId, type UserId } from '$lib/shared/user-id.js';
import {
    getDossierSettings,
    hideDossierItem,
    hideDossierSection,
    setDossierDisabled,
    restoreDossierHidden,
    deleteDossierSettings,
    MAX_HIDDEN_ITEMS,
} from '$lib/server/database/queries/assistant-dossier.queries.js';
import { getDossierText } from '$lib/server/assistant/assistant-dossier/index.js';
import { AssistantKnowledgeResponseSchema } from '$lib/schemas/assistant-knowledge.js';
import { def } from './assistant-knowledge.js';

type Method = 'GET' | 'PATCH' | 'DELETE';

interface Actor {
    id: UserId;
    authMethod?: string;
    isAgeRestricted?: boolean;
}

describe('/me/assistant-knowledge (integration)', () => {
    let sql: postgres.Sql;
    let alice: Actor;
    let bob: Actor;
    let aliceLiked: string;

    async function rated(userId: UserId, title: string, rating: number): Promise<string> {
        const id = crypto.randomUUID();
        await sql`INSERT INTO media_items (id, title, media_type, status, has_files)
                  VALUES (${id}::uuid, ${title}, 'movie', 'active', true)`;
        await sql`INSERT INTO user_ratings (user_id, media_id, rating)
                  VALUES (${userId}, ${id}::uuid, ${rating})`;
        return id;
    }

    async function call(
        method: Method,
        actor: Actor | null,
        opts: { body?: unknown; query?: { chatHistory: boolean } } = {},
    ): Promise<Response> {
        const event = {
            locals: actor
                ? {
                      authMethod: actor.authMethod ?? 'session',
                      user: {
                          userId: actor.id,
                          username: `u_${actor.id.slice(0, 8)}`,
                          userGroups: [],
                          maxAgeRating: null,
                          hasLiveTvPermission: false,
                          isAgeRestricted: actor.isAgeRestricted ?? false,
                      },
                  }
                : {},
        } as never;
        const ctx = { surface: 'internal', input: { body: opts.body, query: opts.query } } as never;
        return def.handlers[method]!(event, ctx);
    }

    async function view(actor: Actor) {
        const res = await call('GET', actor);
        expect(res.status).toBe(200);
        return AssistantKnowledgeResponseSchema.parse(await res.json());
    }

    const linesOf = (v: Awaited<ReturnType<typeof view>>) =>
        v.sections.flatMap((s) => s.lines.map((l) => l.text)).join('\n');

    beforeAll(async () => {
        sql = getTestDb();
        vi.spyOn(features, 'assistantKnowledge', 'get').mockReturnValue(true);
    });

    afterAll(() => {
        vi.restoreAllMocks();
    });

    beforeEach(async () => {
        await truncateTables(sql, [
            ...TEST_TABLES.all,
            'user_assistant_dossier',
            'assistant_messages',
        ]);
        alice = { id: toUserId(generateTestUserId()) };
        bob = { id: toUserId(generateTestUserId()) };
        await ensureTestUser(sql, alice.id);
        await ensureTestUser(sql, bob.id);
        aliceLiked = await rated(alice.id, 'Salt Harbour Alpha', 9);
        await rated(bob.id, 'Iron Meadow Beta', 9);
    });

    describe('queries', () => {
        it('gives the defaults without a row, and keeps users apart', async () => {
            expect(await getDossierSettings(sql, alice.id)).toEqual({
                disabled: false,
                hiddenSections: [],
                hiddenItems: [],
                narrative: null,
                narrativeBuiltAt: null,
                version: 0,
            });
            await hideDossierItem(sql, alice.id, 'likes:x');
            await hideDossierSection(sql, alice.id, 'music');
            await setDossierDisabled(sql, alice.id, true);
            const mine = await getDossierSettings(sql, alice.id);
            expect(mine).toMatchObject({
                disabled: true,
                hiddenSections: ['music'],
                hiddenItems: ['likes:x'],
            });
            expect(mine.version).toBeGreaterThan(0);
            expect(await getDossierSettings(sql, bob.id)).toMatchObject({
                disabled: false,
                hiddenItems: [],
            });
        });

        it('hides idempotently, bounds the list, restores, and deletes the row', async () => {
            await hideDossierItem(sql, alice.id, 'likes:a');
            await hideDossierItem(sql, alice.id, 'likes:a');
            await hideDossierSection(sql, alice.id, 'music');
            await hideDossierSection(sql, alice.id, 'music');
            expect(await getDossierSettings(sql, alice.id)).toMatchObject({
                hiddenItems: ['likes:a'],
                hiddenSections: ['music'],
            });
            await sql`UPDATE user_assistant_dossier
                         SET hidden = jsonb_set(hidden, '{items}',
                               (SELECT jsonb_agg('likes:' || n) FROM generate_series(1, ${MAX_HIDDEN_ITEMS}) n))
                       WHERE user_id = ${alice.id}::uuid`;
            await hideDossierItem(sql, alice.id, 'likes:overflow');
            const full = await getDossierSettings(sql, alice.id);
            expect(full.hiddenItems).toHaveLength(MAX_HIDDEN_ITEMS);
            expect(full.hiddenItems).not.toContain('likes:overflow');

            await setDossierDisabled(sql, alice.id, true);
            await restoreDossierHidden(sql, alice.id);
            expect(await getDossierSettings(sql, alice.id)).toMatchObject({
                disabled: true,
                hiddenItems: [],
                hiddenSections: [],
            });
            await deleteDossierSettings(sql, alice.id);
            expect((await getDossierSettings(sql, alice.id)).disabled).toBe(false);
        });
    });

    describe('access', () => {
        it('answers 401 without a user', async () => {
            for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
                expect((await call(method, null, { body: { enabled: false } })).status).toBe(401);
            }
        });

        it.each(['pat', 'service_token', 'bearer', 'stream_token', 'jellyfin_compat_pat'])(
            'answers 403 to a %s credential and changes nothing',
            async (authMethod) => {
                const token = { ...alice, authMethod };
                for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
                    expect((await call(method, token, { body: { enabled: false } })).status).toBe(
                        403,
                    );
                }
                expect(await getDossierSettings(sql, alice.id)).toMatchObject({ disabled: false });
            },
        );

        it('shows an age-restricted profile nothing and lets it change nothing', async () => {
            const kid = { ...alice, isAgeRestricted: true };
            const v = await view(kid);
            expect(v).toMatchObject({ featureOn: false, sections: [], sources: [] });
            expect((await call('PATCH', kid, { body: { enabled: false } })).status).toBe(403);
            expect(await getDossierSettings(sql, alice.id)).toMatchObject({ disabled: false });
        });

        it('reports featureOn false while FEATURE_ASSISTANT_DOSSIER is off', async () => {
            vi.spyOn(features, 'assistantKnowledge', 'get').mockReturnValue(false);
            try {
                expect(await view(alice)).toMatchObject({ featureOn: false, sections: [] });
                expect((await call('PATCH', alice, { body: { enabled: false } })).status).toBe(403);
            } finally {
                vi.spyOn(features, 'assistantKnowledge', 'get').mockReturnValue(true);
            }
        });

        it('has no id parameter: a user reads and changes only their own state', async () => {
            expect(Object.keys(def.request ?? {})).not.toContain('params');
            expect(linesOf(await view(alice))).toContain('Salt Harbour Alpha');
            expect(linesOf(await view(alice))).not.toContain('Iron Meadow Beta');
            expect(linesOf(await view(bob))).toContain('Iron Meadow Beta');

            await call('PATCH', alice, {
                body: { hideItem: `likes:${aliceLiked}`, enabled: false },
            });
            await call('PATCH', alice, { body: { hideSection: 'music' } });

            expect(await getDossierSettings(sql, bob.id)).toMatchObject({
                disabled: false,
                hiddenItems: [],
                hiddenSections: [],
            });
            const b = await view(bob);
            expect(b.enabled).toBe(true);
            expect(linesOf(b)).toContain('Iron Meadow Beta');

            await call('DELETE', bob);
            expect((await getDossierSettings(sql, alice.id)).disabled).toBe(true);
        });
    });

    describe('what the page shows and what the model reads', () => {
        const model = async (user: Actor) => {
            const r = await getDossierText({
                sql,
                userId: user.id,
                accessCtx: {
                    username: `u_${user.id.slice(0, 8)}`,
                    deniedGroupIds: null,
                    ageRating: null,
                    liveTvAllowed: false,
                    showUnavailableMedia: true,
                },
                size: 'compact',
                sharedSurface: false,
            });
            return r;
        };

        it('lists the own lines of the user, and the model text carries the same ones', async () => {
            const v = await view(alice);
            expect(v).toMatchObject({ enabled: true, featureOn: true });
            const likes = v.sections.find((s) => s.key === 'likes');
            expect(likes?.lines).toEqual([
                { key: `likes:${aliceLiked}`, text: '"Salt Harbour Alpha" 9' },
            ]);
            expect(v.sources).toContain('watch_history');
            expect((await model(alice))?.text).toContain('"Salt Harbour Alpha" 9');
        });

        it('a deleted line leaves both the page and the model text at once; restore brings it back', async () => {
            expect((await model(alice))?.text).toContain('Salt Harbour Alpha');
            const res = await call('PATCH', alice, { body: { hideItem: `likes:${aliceLiked}` } });
            expect(res.status).toBe(200);
            expect(linesOf(AssistantKnowledgeResponseSchema.parse(await res.json()))).not.toContain(
                'Salt Harbour Alpha',
            );
            expect((await model(alice))?.text).not.toContain('Salt Harbour Alpha');

            await call('PATCH', alice, { body: { restoreAll: true } });
            expect(linesOf(await view(alice))).toContain('Salt Harbour Alpha');
            expect((await model(alice))?.text).toContain('Salt Harbour Alpha');
        });

        it('a deleted section leaves the model text', async () => {
            await call('PATCH', alice, { body: { hideSection: 'likes' } });
            const text = (await model(alice))?.text ?? '';
            expect(text).not.toContain('LIKES:');
            expect((await view(alice)).sections.map((s) => s.key)).not.toContain('likes');
        });

        it('the off switch gives the model nothing and the page no sections, until it is on again', async () => {
            const off = await call('PATCH', alice, { body: { enabled: false } });
            expect(AssistantKnowledgeResponseSchema.parse(await off.json())).toMatchObject({
                enabled: false,
                featureOn: true,
                sections: [],
            });
            expect(await model(alice)).toEqual({ text: '', ratings: 0, disabled: true });
            // Bob is untouched.
            expect((await model(bob))?.text).toContain('Iron Meadow Beta');

            await call('PATCH', alice, { body: { enabled: true } });
            expect((await model(alice))?.text).toContain('Salt Harbour Alpha');
        });

        it('answers 409 when the list of deleted lines is full, and 200 for one already in it', async () => {
            await sql`INSERT INTO user_assistant_dossier (user_id, hidden)
                      VALUES (${alice.id}::uuid, jsonb_build_object('sections', '[]'::jsonb,
                        'items', (SELECT jsonb_agg('likes:' || n) FROM generate_series(1, ${MAX_HIDDEN_ITEMS}) n)))`;
            const full = await call('PATCH', alice, { body: { hideItem: 'likes:overflow' } });
            expect(full.status).toBe(409);
            expect(await full.text()).toContain(`${MAX_HIDDEN_ITEMS}`);
            expect((await getDossierSettings(sql, alice.id)).hiddenItems).toHaveLength(
                MAX_HIDDEN_ITEMS,
            );
            expect((await call('PATCH', alice, { body: { hideItem: 'likes:5' } })).status).toBe(
                200,
            );
        });

        it('rejects a PATCH that asks for nothing, an unknown section and a malformed key', async () => {
            const { AssistantKnowledgePatchSchema } =
                await import('$lib/schemas/assistant-knowledge.js');
            expect(AssistantKnowledgePatchSchema.safeParse({}).success).toBe(false);
            expect(
                AssistantKnowledgePatchSchema.safeParse({ hideSection: 'secrets' }).success,
            ).toBe(false);
            expect(AssistantKnowledgePatchSchema.safeParse({ hideItem: 'no colon' }).success).toBe(
                false,
            );
            expect(
                AssistantKnowledgePatchSchema.safeParse({ hideItem: `likes:${aliceLiked}` })
                    .success,
            ).toBe(true);
        });
    });

    describe('forget everything', () => {
        async function chat(userId: UserId): Promise<void> {
            await sql`INSERT INTO assistant_messages (user_id, role, content, context_media_ids)
                      VALUES (${userId}, 'user', 'hello', ${[]})`;
        }
        const chatCount = async (userId: UserId): Promise<number> =>
            (
                await sql<
                    { n: number }[]
                >`SELECT COUNT(*)::int AS n FROM assistant_messages WHERE user_id = ${userId}`
            )[0].n;

        it('deletes the row and keeps the chat history by default', async () => {
            await call('PATCH', alice, { body: { enabled: false } });
            await call('PATCH', alice, { body: { hideSection: 'music' } });
            await chat(alice.id);
            const res = await call('DELETE', alice, { query: { chatHistory: false } });
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ forgotten: true, chatHistoryDeleted: false });
            expect(
                await sql`SELECT 1 FROM user_assistant_dossier WHERE user_id = ${alice.id}::uuid`,
            ).toHaveLength(0);
            expect(await chatCount(alice.id)).toBe(1);
            expect((await view(alice)).enabled).toBe(true);
        });

        it('drops the cached homepage chips of the caller, and only theirs', async () => {
            const chips = cacheManager.for(CACHE_NAMESPACES.assistantHomeChips);
            await chips.set('k-alice', { chips: ['x'] }, undefined, alice.id);
            await chips.set('k-bob', { chips: ['y'] }, undefined, bob.id);
            await call('DELETE', alice, { query: { chatHistory: false } });
            expect(await chips.get('k-alice', alice.id)).toBeNull();
            expect(await chips.get('k-bob', bob.id)).not.toBeNull();
            await call('PATCH', bob, { body: { enabled: false } });
            expect(await chips.get('k-bob', bob.id)).toBeNull();
        });

        it('also deletes the chat history of the caller, and only theirs, when asked', async () => {
            await chat(alice.id);
            await chat(bob.id);
            await call('PATCH', bob, { body: { enabled: false } });
            const res = await call('DELETE', alice, { query: { chatHistory: true } });
            expect(await res.json()).toEqual({ forgotten: true, chatHistoryDeleted: true });
            expect(await chatCount(alice.id)).toBe(0);
            expect(await chatCount(bob.id)).toBe(1);
            expect((await getDossierSettings(sql, bob.id)).disabled).toBe(true);
        });
    });
});

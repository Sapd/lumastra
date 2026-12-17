// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/me/assistant-knowledge.ts: "What the assistant knows about me".
 *
 *   GET    /me/assistant-knowledge                  what the model reads, per section and line
 *   PATCH  /me/assistant-knowledge                  off switch, delete a line or section, restore,
 *                                                   regenerateNarrative (clears the profile note)
 *   DELETE /me/assistant-knowledge[?chatHistory=true]   forget everything
 *
 * Self-scoped by the session: no id parameter exists, every query takes the
 * caller's own user id, and no admin route reads it. Only an interactive
 * session (browser login, forward auth, OIDC) may use it: a token of any kind
 * gets 403, so an app token or a service token cannot read or change what the
 * assistant knows. Kids and age-restricted profiles have no assistant (same
 * rule as the assistant itself), so they get `featureOn: false` and no sections.
 *
 * The text is exactly what `getDossierText` would hand the model for this user
 * at the current size setting, split per section and line (plain, not fenced).
 */

import type { RequestEvent } from '@sveltejs/kit';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { typedJson } from '$lib/server/utils/typed-response.js';
import { getDb } from '$lib/server/database/connection.js';
import { features } from '$lib/server/config.js';
import { getAiConfig } from '$lib/server/config/domains/ai.js';
import { buildSearchAccessContext } from '$lib/server/utils/search-access-context.js';
import {
    getDossierSettings,
    setDossierDisabled,
    hideDossierSection,
    hideDossierItem,
    restoreDossierHidden,
    MAX_HIDDEN_ITEMS,
    deleteDossierSettings,
    clearDossierNarrative,
} from '$lib/server/database/queries/assistant-dossier.queries.js';
import { invalidateHomeChipsCache } from '$lib/server/assistant/home-chips-cache.js';
import { deleteAssistantMessages } from '$lib/server/database/queries/assistant.queries.js';
import { resetNarrativeAttempt } from '$lib/server/assistant/assistant-dossier/narrative-service.js';
import {
    getDossierView,
    invalidateDossierCache,
} from '$lib/server/assistant/assistant-dossier/index.js';
import {
    AssistantKnowledgeForgetQuerySchema,
    AssistantKnowledgeForgetResponseSchema,
    AssistantKnowledgePatchSchema,
    AssistantKnowledgeResponseSchema,
    type AssistantKnowledgeResponse,
} from '$lib/schemas/assistant-knowledge.js';
import type { UserId } from '$lib/shared/user-id';

/** Credentials that are a person at a browser; tokens never qualify. */
const INTERACTIVE = new Set(['session', 'forward_auth', 'oidc']);

type Caller = NonNullable<RequestEvent['locals']['user']>;

/** The session user, or the response to send instead. */
function caller(event: RequestEvent): { user: Caller } | { denied: Response } {
    const user = event.locals.user;
    if (!user?.username) return { denied: ApiProblem.unauthorized() };
    if (!INTERACTIVE.has(event.locals.authMethod ?? '')) {
        return {
            denied: ApiProblem.forbidden(
                'What the assistant knows about you is only available in your own signed-in session',
            ),
        };
    }
    return { user };
}

/** The assistant is available to this user (kids and age-restricted profiles have none). */
const assistantAvailable = (user: Caller): boolean =>
    features.assistantKnowledge && !user.isAgeRestricted;

async function readView(user: Caller): Promise<Response> {
    const sql = getDb();
    if (!sql) return ApiProblem.dependencyUnavailable('Database is unavailable');
    const userId = user.userId as UserId;
    const settings = await getDossierSettings(sql, userId).catch(() => null);
    if (!settings) return ApiProblem.dependencyUnavailable('Database is unavailable');

    const empty: AssistantKnowledgeResponse = {
        enabled: !settings.disabled,
        featureOn: assistantAvailable(user),
        sections: [],
        sources: [],
    };
    if (!empty.featureOn || settings.disabled)
        return typedJson(AssistantKnowledgeResponseSchema, empty);

    const ai = getAiConfig();
    const view = await getDossierView({
        sql,
        userId,
        accessCtx: await buildSearchAccessContext(sql, user),
        size: ai.assistantContextSize === 'large' ? 'large' : 'compact',
    });
    if (!view) return ApiProblem.dependencyUnavailable('The assistant knowledge could not be read');
    return typedJson(AssistantKnowledgeResponseSchema, {
        ...empty,
        sections: view.sections.map((s) => ({
            key: s.key,
            title: s.title,
            lines: s.lines,
        })),
        sources: view.sources,
    });
}

export const def = defineEndpoint({
    auth: { kind: 'user' },
    request: {
        body: AssistantKnowledgePatchSchema,
        bodyMethods: ['PATCH'],
        query: AssistantKnowledgeForgetQuerySchema,
        queryMethods: ['DELETE'],
    },
    handlers: {
        GET: async (event) => {
            const who = caller(event);
            if ('denied' in who) return who.denied;
            return readView(who.user);
        },

        PATCH: async (event, ctx) => {
            const who = caller(event);
            if ('denied' in who) return who.denied;
            // Kids and age-restricted profiles have no assistant, so nothing to change.
            if (!assistantAvailable(who.user)) {
                return ApiProblem.forbidden('The assistant is not available for this profile');
            }
            const body = ctx.input?.body as
                ReturnType<typeof AssistantKnowledgePatchSchema.parse> | undefined;
            if (body === undefined) {
                return ApiProblem.validationFailed([
                    { field: 'body', message: 'At least one field is required' },
                ]);
            }
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database is unavailable');
            const userId = who.user.userId as UserId;

            if (body.restoreAll) await restoreDossierHidden(sql, userId);
            if (body.enabled !== undefined) await setDossierDisabled(sql, userId, !body.enabled);
            if (body.hideSection !== undefined) {
                await hideDossierSection(sql, userId, body.hideSection);
                // Deleting the note deletes the stored text, not just its display.
                if (body.hideSection === 'narrative') await clearDossierNarrative(sql, userId);
            }
            if (body.regenerateNarrative) {
                await clearDossierNarrative(sql, userId);
                await resetNarrativeAttempt(userId);
            }
            const itemHidden =
                body.hideItem === undefined || (await hideDossierItem(sql, userId, body.hideItem));
            await invalidateDossierCache(userId);
            await invalidateHomeChipsCache(userId);
            if (!itemHidden) {
                return ApiProblem.conflict(
                    `You can delete at most ${MAX_HIDDEN_ITEMS} single lines. Restore some lines or delete whole sections instead.`,
                );
            }
            return readView(who.user);
        },

        DELETE: async (event, ctx) => {
            const who = caller(event);
            if ('denied' in who) return who.denied;
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database is unavailable');
            const userId = who.user.userId as UserId;
            const query = ctx.input?.query as { chatHistory: boolean } | undefined;
            const withHistory = query?.chatHistory === true;

            await deleteDossierSettings(sql, userId);
            await resetNarrativeAttempt(userId);
            if (withHistory) await deleteAssistantMessages(sql, userId);
            await invalidateDossierCache(userId);
            await invalidateHomeChipsCache(userId);
            return typedJson(AssistantKnowledgeForgetResponseSchema, {
                forgotten: true,
                chatHistoryDeleted: withHistory,
            });
        },
    },
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/assistant/home-list-row.ts: one pill of the homepage box's list row.
 *
 *   GET /api/assistant/home/list-row/{groupId}   `{ id, name, tiles }`, at most 10 tiles
 *
 * `groupId` is a curated group id (one service) or `mixed` (the blend). The
 * tiles are access-scoped exactly like the box's own row (library boundary,
 * requestable titles only for users who may request). An age-restricted
 * profile has no assistant: 403. An id that is no group: 404. Web only (the
 * internal surface), mounted by hand next to the other assistant routes.
 */

import { json } from '@sveltejs/kit';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { config, features } from '$lib/server/config';
import { getDb } from '$lib/server/database/connection.js';
import { buildSearchAccessContext } from '$lib/server/utils/search-access-context.js';
import { getListRowChoice } from '$lib/server/assistant/list-row-choice.service.js';
import { HomeListRowResponseSchema } from '$lib/schemas/assistant-ui.js';

export const def = defineEndpoint({
    auth: { kind: 'user' },
    handlers: {
        GET: async (event) => {
            const user = event.locals.user;
            if (!user?.userId) return ApiProblem.unauthorized();
            if (!config.FEATURE_HOME_ASSISTANT || !features.aiAssistant) {
                return ApiProblem.notFound('The homepage assistant is not available');
            }
            if (user.isAgeRestricted) {
                return ApiProblem.forbidden('The assistant is not available for this profile');
            }
            const groupId = event.params.groupId ?? '';
            if (groupId.length === 0 || groupId.length > 200) {
                return ApiProblem.notFound('Unknown list');
            }
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database is unavailable');
            try {
                const row = await getListRowChoice({
                    sql,
                    user,
                    accessCtx: await buildSearchAccessContext(sql, user),
                    groupId,
                });
                if (row === 'unknown') return ApiProblem.notFound('Unknown list');
                return json(HomeListRowResponseSchema.parse(row));
            } catch {
                return ApiProblem.dependencyUnavailable('The list could not be read');
            }
        },
    },
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The assistant's taste dossier: facts about one user (`facts.ts`) rendered to
 * prompt text (`render.ts`) and cached per user, size and access scope.
 *
 * The cache is what makes the text byte-identical across the questions of a
 * session, so the provider's prompt cache serves [static rules + dossier]. It
 * holds user-private text: the key carries the user id and the access suffix
 * (`scopedCacheKey`), the entry lives 30 minutes, and the text is never
 * logged, only its size.
 *
 * Never built for a shared surface (`sharedSurface`), which has no per-user
 * data by design.
 *
 * @module server/assistant/assistant-dossier
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';
import { cacheManager, CACHE_NAMESPACES } from '$lib/server/cache/index.js';
import { Logger } from '$lib/server/utils/logger.js';
import {
    scopedCacheKey,
    type SearchAccessContext,
} from '$lib/server/utils/search-access-context.js';
import type { AssistantContextSize } from '../assistant-context-size.js';
import { computeDossierFacts } from './facts.js';
import { renderDossier } from './render.js';

export { loadRecentPlays } from './facts.js';
export { renderRecentPlays } from './render.js';

const logger = Logger.for('AssistantDossier');

/** Bumped when the rendered shape changes, so no old text is served. */
const CACHE_VERSION = 'v1';

export interface GetDossierTextArgs {
    sql: postgres.Sql;
    userId: UserId;
    accessCtx: SearchAccessContext;
    size: AssistantContextSize;
    /** The run answers a room others read: no dossier, ever. */
    sharedSurface: boolean;
}

/**
 * The rendered dossier for this user, or null when there is none to give (a
 * shared surface, or the build failed: the caller then falls back to the plain
 * taste blocks).
 */
export async function getDossierText(args: GetDossierTextArgs): Promise<string | null> {
    const { sql, userId, accessCtx, size, sharedSurface } = args;
    if (sharedSurface) return null;

    const cache = cacheManager.for(CACHE_NAMESPACES.assistantDossier);
    const key = scopedCacheKey(`dossier-${CACHE_VERSION}`, accessCtx, [userId, size]);
    try {
        const cached = await cache.get<string>(key);
        if (typeof cached === 'string' && cached.length > 0) return cached;
    } catch {
        // A cache fault only costs a rebuild.
    }

    try {
        const started = Date.now();
        const facts = await computeDossierFacts(sql, userId, accessCtx, size);
        const text = renderDossier(facts, size);
        logger.debug('Assistant dossier built', {
            size,
            chars: text.length,
            ms: Date.now() - started,
        });
        try {
            await cache.set(key, text);
        } catch {
            // Not cached: the next question rebuilds it.
        }
        return text;
    } catch (err) {
        logger.warn('Assistant dossier could not be built', {
            error: err instanceof Error ? err.message : String(err),
        });
        return null;
    }
}

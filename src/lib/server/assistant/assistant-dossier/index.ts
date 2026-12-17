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
import { computeDossierFacts, loadRecentPlays } from './facts.js';
import { renderDossier, renderRecentPlays } from './render.js';

const logger = Logger.for('AssistantDossier');

/** Bumped when the rendered shape changes, so no old text is served. */
const CACHE_VERSION = 'v2';
/** The RECENT line changes after every play; a minute is the longest it may lag. */
const RECENT_TTL_MS = 60_000;

export interface GetDossierTextArgs {
    sql: postgres.Sql;
    userId: UserId;
    accessCtx: SearchAccessContext;
    size: AssistantContextSize;
    /** The run answers a room others read: no dossier, ever. */
    sharedSurface: boolean;
}

export interface DossierText {
    text: string;
    /** Ratings the dossier lists (likes + dislikes), for the usage record. */
    ratings: number;
}

/** Builds in flight, keyed like the cache entry: concurrent misses share one build. */
const inFlight = new Map<string, Promise<DossierText | null>>();

/**
 * The rendered dossier for this user, or null when there is none to give (a
 * shared surface, or the build failed: the caller then falls back to the plain
 * taste blocks).
 *
 * A build in which any section failed is returned but NOT cached, so a database
 * hiccup cannot freeze a partial dossier for 30 minutes. The entry is stored
 * under the user id (`deleteUserCache(userId)` drops it on erasure).
 */
export async function getDossierText(args: GetDossierTextArgs): Promise<DossierText | null> {
    const { sql, userId, accessCtx, size, sharedSurface } = args;
    if (sharedSurface) return null;

    const cache = cacheManager.for(CACHE_NAMESPACES.assistantDossier);
    const key = scopedCacheKey(`dossier-${CACHE_VERSION}`, accessCtx, [userId, size]);
    try {
        const cached = await cache.get<DossierText>(key, userId);
        if (cached && typeof cached.text === 'string' && cached.text.length > 0) return cached;
    } catch {
        // A cache fault only costs a rebuild.
    }

    const running = inFlight.get(key);
    if (running) return running;
    const build = (async (): Promise<DossierText | null> => {
        try {
            const started = Date.now();
            const facts = await computeDossierFacts(sql, userId, accessCtx, size);
            const value: DossierText = {
                text: renderDossier(facts, size),
                ratings: facts.likes.length + facts.dislikes.length,
            };
            logger.debug('Assistant dossier built', {
                size,
                chars: value.text.length,
                failedSections: facts.failedSections.length,
                ms: Date.now() - started,
            });
            if (facts.failedSections.length === 0) {
                try {
                    await cache.set(key, value, undefined, userId);
                } catch {
                    // Not cached: the next question rebuilds it.
                }
            }
            return value;
        } catch (err) {
            logger.warn('Assistant dossier could not be built', {
                error: err instanceof Error ? err.message : String(err),
            });
            return null;
        } finally {
            inFlight.delete(key);
        }
    })();
    inFlight.set(key, build);
    return build;
}

/**
 * The fenced RECENT line (plays of the last 24 hours) for this user, cached for
 * a minute per user and access scope. '' when there are none or the read fails.
 */
export async function getRecentPlaysBlock(args: {
    sql: postgres.Sql;
    userId: UserId;
    accessCtx: SearchAccessContext;
}): Promise<string> {
    const { sql, userId, accessCtx } = args;
    const cache = cacheManager.for(CACHE_NAMESPACES.assistantDossier);
    const key = scopedCacheKey(`recent-${CACHE_VERSION}`, accessCtx, [userId]);
    try {
        const cached = await cache.get<string>(key, userId);
        if (typeof cached === 'string') return cached;
    } catch {
        // Rebuild.
    }
    try {
        const block = renderRecentPlays(await loadRecentPlays(sql, userId, accessCtx));
        try {
            await cache.set(key, block, RECENT_TTL_MS, userId);
        } catch {
            // Not cached.
        }
        return block;
    } catch {
        return '';
    }
}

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
import {
    getDossierSettings,
    type DossierSettings,
} from '$lib/server/database/queries/assistant-dossier.queries.js';
import { computeDossierFacts, loadRecentPlays } from './facts.js';
import { maybeScheduleNarrative } from './narrative-service.js';
import {
    buildDossierSections,
    renderDossier,
    renderRecentPlays,
    type DossierSection,
} from './render.js';

const logger = Logger.for('AssistantDossier');

/** Bumped when the rendered shape changes, so no old text is served. */
const CACHE_VERSION = 'v3';
/** The RECENT line changes after every play; a minute is the longest it may lag. */
const RECENT_TTL_MS = 60_000;

export interface GetDossierTextArgs {
    sql: postgres.Sql;
    userId: UserId;
    accessCtx: SearchAccessContext;
    size: AssistantContextSize;
    /** The run answers a room others read: no dossier, ever. */
    sharedSurface: boolean;
    /** The user's UI locale: the language a taste narrative is written in. */
    locale?: string;
    /** Whom the (background) narrative call is charged to. */
    isAdmin?: boolean;
    /**
     * The user's settings, when the caller already read them (see
     * `readDossierSettings`): `null` = unreadable (treated as off). Left out,
     * they are read here.
     */
    settings?: DossierSettings | null;
}

/** The user's settings, or null when they cannot be read (which means "off"). */
export async function readDossierSettings(
    sql: postgres.Sql,
    userId: UserId,
): Promise<DossierSettings | null> {
    try {
        return await getDossierSettings(sql, userId);
    } catch {
        return null;
    }
}

export interface DossierText {
    text: string;
    /** Ratings the dossier lists (likes + dislikes), for the usage record. */
    ratings: number;
    /**
     * The user switched the assistant's knowledge off (or the switch could not be
     * read): `text` is empty and the caller must not fall back to other taste blocks.
     */
    disabled?: true;
}

const OFF: DossierText = { text: '', ratings: 0, disabled: true };

/** Where the facts come from, as stable ids the knowledge page translates. */
export function dossierSources(accessCtx: SearchAccessContext): string[] {
    return [
        'watch_history',
        'ratings',
        'lists',
        'series_follows',
        'preferences',
        'devices',
        'music',
        ...(accessCtx.liveTvAllowed ? ['live_tv'] : []),
        'calendar',
    ];
}

/**
 * Drop the cached dossier of this user. Called after every change to the
 * user's knowledge settings (the cache key also carries the settings version,
 * so a build racing the change can never serve the old text).
 */
export async function invalidateDossierCache(userId: UserId): Promise<void> {
    try {
        await cacheManager.for(CACHE_NAMESPACES.assistantDossier).deleteUserCache(userId);
    } catch (err) {
        logger.warn('Assistant dossier cache could not be cleared', {
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

const hiddenOf = (settings: DossierSettings) => ({
    sections: settings.hiddenSections,
    items: settings.hiddenItems,
});

export interface DossierView {
    sections: DossierSection[];
    sources: string[];
}

/**
 * What the model would read for this user right now, per section and line (the
 * knowledge page). Built from the same facts and the same renderer as
 * `getDossierText`, with the user's deletions applied; not cached, the page is
 * opened rarely. Null when the facts could not be built.
 */
export async function getDossierView(args: {
    sql: postgres.Sql;
    userId: UserId;
    accessCtx: SearchAccessContext;
    size: AssistantContextSize;
}): Promise<DossierView | null> {
    const { sql, userId, accessCtx, size } = args;
    try {
        const settings = await getDossierSettings(sql, userId);
        const facts = await computeDossierFacts(sql, userId, accessCtx, size);
        return {
            sections: buildDossierSections(facts, size, hiddenOf(settings), settings.narrative),
            sources: dossierSources(accessCtx),
        };
    } catch (err) {
        logger.warn('Assistant dossier view could not be built', {
            error: err instanceof Error ? err.message : String(err),
        });
        return null;
    }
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

    // The user's own switch and deletions. Unreadable means off: a privacy
    // control must not fall back to "show everything".
    const settings =
        args.settings !== undefined ? args.settings : await readDossierSettings(sql, userId);
    if (!settings || settings.disabled) return OFF;

    const cache = cacheManager.for(CACHE_NAMESPACES.assistantDossier);
    const key = scopedCacheKey(`dossier-${CACHE_VERSION}-u${settings.version}`, accessCtx, [
        userId,
        size,
    ]);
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
                text: renderDossier(facts, size, hiddenOf(settings), settings.narrative),
                ratings: facts.likes.length + facts.dislikes.length,
            };
            // The narrative is written for the NEXT question, in the background.
            void maybeScheduleNarrative({
                sql,
                userId,
                accessCtx,
                facts,
                size,
                settings,
                locale: args.locale,
                isAdmin: args.isAdmin,
                onStored: () => invalidateDossierCache(userId),
            }).catch(() => undefined);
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
            // With deletions on record the plain ratings/watched blocks would
            // bypass them, so the caller must treat the knowledge as unavailable.
            return settings.hiddenItems.length + settings.hiddenSections.length > 0 ? OFF : null;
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
    /** As for `getDossierText`: already read by the caller (null = unreadable). */
    settings?: DossierSettings | null;
}): Promise<string> {
    const { sql, userId, accessCtx } = args;
    const settings =
        args.settings !== undefined ? args.settings : await readDossierSettings(sql, userId);
    if (!settings || settings.disabled) return '';
    const cache = cacheManager.for(CACHE_NAMESPACES.assistantDossier);
    const key = scopedCacheKey(`recent-${CACHE_VERSION}-u${settings.version}`, accessCtx, [userId]);
    try {
        const cached = await cache.get<string>(key, userId);
        if (typeof cached === 'string') return cached;
    } catch {
        // Rebuild.
    }
    try {
        const block = renderRecentPlays(
            await loadRecentPlays(sql, userId, accessCtx),
            hiddenOf(settings),
        );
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

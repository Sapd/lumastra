// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Decides whether a user gets the assistant box on the homepage, and with
 * which suggestion chips.
 *
 * The homepage must never wait for this and never show an error for it:
 * - nothing here waits for the model or the provider. The provider verdict
 *   comes from a cache that refreshes in the background. With
 *   `ASSISTANT_AI_CHIPS` on, a visit may QUEUE one background model call for
 *   the user's suggestion chips (at most three a day); the load does not wait
 *   for it and that render does not use its result;
 * - chips come from caches; a miss starts a background rebuild and this
 *   render gets the fixed chips;
 * - anything that goes wrong means "search only", never a thrown load.
 *
 * Every signed-in user gets the box. Where the assistant cannot be used (feature
 * off, no AI provider answering, age-restricted profile) the data is the
 * search-only object: no chips, tiles, list row or persona, so none of the
 * history/AI-chip work below runs for them (a kid's visit stays as cheap as it
 * was) and the box never calls the assistant.
 *
 * @module server/assistant/home-assistant.service
 */

import type postgres from 'postgres';
import type {
    HomeAssistantData,
    HomeChip,
    HomeListRow,
    HomeTile,
} from '$lib/schemas/assistant-ui.js';
import { cacheManager, CACHE_NAMESPACES } from '$lib/server/cache';
import { config, features } from '$lib/server/config';
import { getAiConfig } from '$lib/server/config/domains/ai.js';
import type { UserContext } from '$lib/server/types.js';
import { Logger } from '$lib/server/utils/logger';
import {
    buildSearchAccessContext,
    scopedCacheKey,
    type SearchAccessContext,
} from '$lib/server/utils/search-access-context.js';
import { getCachedAiChips, scheduleAiChips } from './ai-chips.service.js';
import { getProviderHealth } from './assistant-health.js';
import { assistantContextLimits } from './assistant-context-size.js';
import { getExternalIdFor } from '$lib/utils/external-ids.js';
import { hashSeed } from '$lib/shared/assistant-persona.js';
import {
    buildHistoryChipsAndTiles,
    lastFinishedSeriesKey,
    mixChips,
} from './home-chips.service.js';
import { buildCuratedListRow, curatedCardKey } from './curated-list-row.js';

const logger = Logger.for('HomeAssistant');

/** Milliseconds: the cache takes its TTL in ms. */
const HISTORY_CHIPS_TTL_MS = 15 * 60 * 1000;

interface CachedHistoryChips {
    chips: HomeChip[];
    /** Poster tiles for the modal; absent in entries written before they existed. */
    tiles?: HomeTile[];
    /**
     * Today's curated list row: null when no list had enough, absent in entries
     * written before the row existed.
     */
    listRow?: HomeListRow | null;
    /** Identifies the series finished most recently; drives AI chip regeneration. */
    fingerprint: string;
}

const refreshing = new Set<string>();

/** Rebuild the history chips in the background; at most one rebuild per key. */
function refreshHistoryChips(
    key: string,
    args: {
        sql: postgres.Sql;
        user: UserContext;
        accessCtx: SearchAccessContext;
        locale: string;
    },
): void {
    if (refreshing.has(key)) return;
    refreshing.add(key);
    void (async () => {
        try {
            const chipArgs = {
                sql: args.sql,
                userId: args.user.userId,
                accessCtx: args.accessCtx,
                locale: args.locale,
            };
            const [{ chips, tiles }, fingerprint] = await Promise.all([
                buildHistoryChipsAndTiles(chipArgs),
                lastFinishedSeriesKey(chipArgs),
            ]);
            // One curated list a day per user; the top row's titles are not repeated in it.
            const listRow = await buildCuratedListRow({
                sql: args.sql,
                user: args.user,
                accessCtx: args.accessCtx,
                seed: hashSeed(String(args.user.userId)),
                day: new Date().toISOString().slice(0, 10),
                exclude: new Set(tiles.map((tile) => curatedCardKey(tile.movie))),
            });
            await cacheManager
                .for(CACHE_NAMESPACES.assistantHomeChips)
                .set(
                    key,
                    { chips, tiles, listRow, fingerprint } satisfies CachedHistoryChips,
                    HISTORY_CHIPS_TTL_MS,
                    String(args.user.userId),
                );
        } catch (err) {
            logger.debug('History chips could not be rebuilt', {
                error: err instanceof Error ? err.message : String(err),
            });
        } finally {
            refreshing.delete(key);
        }
    })();
}

export interface LoadHomeAssistantArgs {
    user: UserContext | null | undefined;
    sql: postgres.Sql | null;
    /** UI locale of the request, for the AI-written and the answered chips. */
    locale?: string;
}

/** The box without the assistant: the library search only. Nothing here costs a query. */
export function searchOnlyHomeAssistant(): HomeAssistantData {
    return { mode: 'search', chatbotName: '', chips: [] };
}

/**
 * The box's data: the full assistant box, the search-only box where the AI
 * cannot be used, or null when there is no signed-in user (or no database).
 */
export async function loadHomeAssistant(
    args: LoadHomeAssistantArgs,
): Promise<HomeAssistantData | null> {
    const { user, sql } = args;
    if (!user?.userId || !sql) return null;
    try {
        if (!config.FEATURE_HOME_ASSISTANT || !features.aiAssistant) {
            return searchOnlyHomeAssistant();
        }
        if (user.isAgeRestricted) return searchOnlyHomeAssistant();
        // Read (and, when stale, refresh in the background) only for users who
        // could get the assistant. 'unknown' counts as not green.
        if (getProviderHealth() !== 'ok') return searchOnlyHomeAssistant();

        const accessCtx = await buildSearchAccessContext(sql, user);
        // The answered chips are written in the request locale, so each locale has its own entry.
        const locale = args.locale?.toLowerCase().startsWith('de') ? 'de' : 'en';
        // Request permission decides whether requestable posters are cached: part of the key.
        const key = scopedCacheKey(
            `v2:history-chips:${user.userId}:${locale}`,
            accessCtx,
            user.hasRequestPermission ? ['req'] : undefined,
        );
        const cached = await cacheManager
            .for(CACHE_NAMESPACES.assistantHomeChips)
            .get<CachedHistoryChips>(key, String(user.userId))
            .catch(() => null);
        // An entry written before the poster tiles (or the curated list row) existed
        // lacks them: rebuild it now rather than show the modal without its rows for
        // up to 15 minutes.
        // Same for a row cached before it carried its pills.
        if (
            !cached ||
            cached.tiles === undefined ||
            cached.listRow === undefined ||
            (cached.listRow !== null && cached.listRow.choices === undefined)
        ) {
            refreshHistoryChips(key, { sql, user, accessCtx, locale });
        }

        // AI-written chips are an opt-in of their own: they cost model calls
        // that no user budget accounts for.
        const aiChipsEnabled = config.ASSISTANT_AI_CHIPS === true;
        const aiChips = aiChipsEnabled
            ? await getCachedAiChips(user.userId, accessCtx, locale)
            : [];
        if (aiChipsEnabled && cached) {
            // Only once the fingerprint is known: scheduling with a guess would
            // spend a generation on a set that is thrown away a moment later.
            scheduleAiChips({
                sql,
                userId: user.userId,
                accessCtx,
                fingerprint: cached.fingerprint,
                locale: args.locale,
            });
        }

        return {
            mode: 'full',
            chatbotName: getAiConfig().assistantName || 'Assistant',
            historyTurns: assistantContextLimits(getAiConfig().assistantContextSize)
                .boxHistoryTurns,
            // The time of day is the browser's business: cached chips must not carry it.
            persona: { seed: hashSeed(String(user.userId)) },
            tiles: cached?.tiles ?? [],
            listRow: cached?.listRow ?? null,
            chips: mixChips(cached?.chips ?? [], aiChips, {
                listLabel: cached?.listRow?.name,
                liveTv: accessCtx.liveTvAllowed,
                requests: Boolean(user.hasRequestPermission) && config.FEATURE_ASSISTANT_WRITES,
            }),
        };
    } catch (err) {
        logger.warn('Homepage assistant box unavailable, search only', {
            error: err instanceof Error ? err.message : String(err),
        });
        return searchOnlyHomeAssistant();
    }
}

/**
 * The same data without the poster tile of the series the homepage hero leads
 * with: the hero already shows it, so the modal's first screen does not repeat
 * it. `heroKey` is the hero lead's internal series or media id.
 */
export function withoutHeroTile(
    data: HomeAssistantData | null,
    heroKey: string | null | undefined,
): HomeAssistantData | null {
    if (!data?.tiles?.length || !heroKey) return data;
    return {
        ...data,
        tiles: data.tiles.filter(
            (tile) => getExternalIdFor(tile.movie.externalIds, 'internal') !== heroKey,
        ),
    };
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * One pill of the homepage box's list row, on demand: the tiles of a service
 * (a curated group) or of the blend (`mixed`), access-scoped for the caller.
 *
 * Cached 15 minutes per user, day, pill and access scope in the home chips
 * namespace (so forgetting what the assistant knows clears it too). The key is
 * scoped like the home chips key, including the request permission, because
 * requestable posters are part of the answer.
 *
 * @module server/assistant/list-row-choice.service
 */

import type postgres from 'postgres';
import type { HomeTile } from '$lib/schemas/assistant-ui.js';
import { cacheManager, CACHE_NAMESPACES } from '$lib/server/cache';
import type { UserContext } from '$lib/server/types.js';
import {
    scopedCacheKey,
    type SearchAccessContext,
} from '$lib/server/utils/search-access-context.js';
import { hashSeed } from '$lib/shared/assistant-persona.js';
import { loadChoiceTiles } from './curated-list-row.js';

const CHOICE_TTL_MS = 15 * 60 * 1000;

export interface ListRowChoice {
    id: string;
    name: string;
    tiles: HomeTile[];
}

/** The pill's row; `'unknown'` for an id that is no group. Throws when the read fails. */
export async function getListRowChoice(args: {
    sql: postgres.Sql;
    user: UserContext;
    accessCtx: SearchAccessContext;
    groupId: string;
    /** `YYYY-MM-DD`; the clock's, for tests. */
    day?: string;
}): Promise<ListRowChoice | 'unknown'> {
    const { sql, user, accessCtx, groupId } = args;
    const day = args.day ?? new Date().toISOString().slice(0, 10);
    // The group id is the caller's text: hash it so no key separator can get in.
    const key = scopedCacheKey(
        `v1:list-row:${user.userId}:${day}:${hashSeed(groupId).toString(36)}:${groupId.length}`,
        accessCtx,
        user.hasRequestPermission ? ['req'] : undefined,
    );
    const cache = cacheManager.for(CACHE_NAMESPACES.assistantHomeChips);
    const cached = await cache.get<ListRowChoice>(key, String(user.userId)).catch(() => null);
    if (cached) return cached;
    const found = await loadChoiceTiles(
        { sql, user, accessCtx, seed: hashSeed(String(user.userId)), day },
        groupId,
    );
    // An unknown id is not cached: any text could be asked for.
    if (found === 'unknown') return 'unknown';
    const row: ListRowChoice = { id: groupId, ...found };
    await cache.set(key, row, CHOICE_TTL_MS, String(user.userId)).catch(() => undefined);
    return row;
}

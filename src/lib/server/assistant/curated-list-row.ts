// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The second poster row of the homepage box: one curated list (a group of
 * them, see `curated-list-groups`) per user and day.
 *
 * The choice is deterministic: a weighted random order keyed by the user's
 * persona seed and the day, weights 1 + the number of the list's titles the
 * user watched (capped), so lists the user's history overlaps come up more
 * often but none is shut out. The first list in that order that still has
 * {@link ROW_MIN_TILES} usable titles (after the top row's titles are left
 * out) is the row.
 *
 * @module server/assistant/curated-list-row
 */

import type postgres from 'postgres';
import type { HomeListRow } from '$lib/schemas/assistant-ui.js';
import type { UserContext } from '$lib/server/types.js';
import { Logger } from '$lib/server/utils/logger';
import type { SearchAccessContext } from '$lib/server/utils/search-access-context.js';
import { hashSeed } from '$lib/shared/assistant-persona.js';
import {
    curatedCardKey,
    loadCuratedListCards,
    loadGroupItems,
    loadListCounts,
    loadWatchedKeys,
    watchOverlap,
} from './curated-list-cards.js';
import { groupCuratedLists, type CuratedGroup } from './curated-list-groups.js';

const logger = Logger.for('CuratedListRow');

/** A row with fewer usable titles is not worth showing. */
export const ROW_MIN_TILES = 3;
export const ROW_MAX_TILES = 6;
/** Watched titles that raise a list's weight; more do not. */
export const OVERLAP_CAP = 8;
/** Groups looked at before giving up (each costs availability queries). */
const GROUPS_TRIED = 4;
const LABEL_MAX_CHARS = 40;

/** The weight of a list with `overlap` watched titles. */
export function listWeight(overlap: number): number {
    return 1 + Math.min(Math.max(0, overlap), OVERLAP_CAP);
}

/**
 * The groups in the order this user gets them today: weighted random
 * (Efraimidis-Spirakis) with a hash of seed, day and group id as the randomness.
 */
export function orderGroups(
    groups: readonly CuratedGroup[],
    overlap: ReadonlyMap<string, number>,
    seed: number,
    day: string,
): CuratedGroup[] {
    return groups
        .map((group) => {
            // (0, 1): never exactly 0, so the logarithm is finite.
            const u = (hashSeed(`${seed}|${day}|curated|${group.id}`) + 1) / 4294967297;
            const weight = listWeight(overlap.get(group.id) ?? 0);
            return { group, key: Math.log(u) / weight };
        })
        .sort((a, b) => b.key - a.key || a.group.id.localeCompare(b.group.id))
        .map((entry) => entry.group);
}

export interface CuratedRowArgs {
    sql: postgres.Sql;
    user: UserContext;
    accessCtx: SearchAccessContext;
    /** The user's persona seed (`hashSeed(userId)`). */
    seed: number;
    /** `YYYY-MM-DD`; the clock's, for tests. */
    day: string;
    /** Card keys the top row already shows. */
    exclude: ReadonlySet<string>;
}

/** The day's row, or null when no list has enough to show. Never throws. */
export async function buildCuratedListRow(args: CuratedRowArgs): Promise<HomeListRow | null> {
    try {
        if (args.user.isAgeRestricted) return null;
        const { CURATED_LISTS } = await import('$lib/server/ai/list-sync.js');
        const groups = groupCuratedLists(CURATED_LISTS);
        if (groups.length === 0) return null;
        const watched = await loadWatchedKeys(args.sql, args.user);
        // Read once: a group whose lists are all empty costs no item queries.
        const counts = await loadListCounts();
        const synced = counts
            ? groups.filter((group) => group.lists.some((list) => (counts.get(list.id) ?? 0) > 0))
            : groups;
        const itemsOf = new Map<string, Awaited<ReturnType<typeof loadGroupItems>>>();
        const overlap = new Map<string, number>();
        for (const group of synced) {
            const items = await loadGroupItems(group);
            itemsOf.set(group.id, items);
            overlap.set(group.id, watchOverlap(items, watched));
        }
        for (const group of orderGroups(synced, overlap, args.seed, args.day).slice(
            0,
            GROUPS_TRIED,
        )) {
            const cards = await loadCuratedListCards(args.sql, args.user, args.accessCtx, group, {
                limit: ROW_MAX_TILES,
                exclude: args.exclude,
                itemsByList: itemsOf.get(group.id),
                watched,
            });
            if (cards.length < ROW_MIN_TILES) continue;
            return {
                id: group.id,
                name: group.label.slice(0, LABEL_MAX_CHARS),
                tiles: cards.map((movie) => ({ kind: 'list' as const, movie })),
            };
        }
        return null;
    } catch (err) {
        logger.debug('Curated list row unavailable', {
            error: err instanceof Error ? err.message : String(err),
        });
        return null;
    }
}

export { curatedCardKey };

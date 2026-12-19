// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The second poster row of the homepage box: one curated list (a group of
 * them, see `curated-list-groups`) per user and day.
 *
 * The choice is deterministic: a weighted random order keyed by the user's
 * persona seed and the day, weights 1 + the number of the list's titles the
 * user watched (capped), so lists the user's history overlaps come up more
 * often but none is shut out. A blend of several services ({@link MIXED_ID})
 * takes part as one more candidate, weighted by the average of the services.
 * The first candidate in that order that still has {@link ROW_MIN_TILES} usable
 * titles (after the top row's titles are left out) is the row; the other
 * qualifying services are its pills ({@link HomeListRow.choices}).
 *
 * @module server/assistant/curated-list-row
 */

import type postgres from 'postgres';
import type { HomeListChoice, HomeListRow, HomeTile } from '$lib/schemas/assistant-ui.js';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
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
export const ROW_MAX_TILES = 10;
/** Watched titles that raise a list's weight; more do not. */
export const OVERLAP_CAP = 8;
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

/**
 * The id of the blend of several services. It is a candidate of the daily
 * rotation next to the services; the client words its pill and heading itself.
 */
export const MIXED_ID = 'mixed';
const MIXED_NAME = 'Mixed';
/**
 * Services whose usable titles are looked at (each costs availability
 * queries). High enough for every list the sync knows today: a lower cap let
 * generic lists crowd out services the user's library does have titles of.
 */
export const SERVICES_CHECKED = 24;

type Cards = RecommendedMovie[];

interface Rotation {
    /** The services and the blend, in the order this user gets them today. */
    order: CuratedGroup[];
    itemsOf: Map<string, Awaited<ReturnType<typeof loadGroupItems>>>;
    watched: Set<string>;
}

/** The rotation of the day, or null when no list has anything synced. */
async function rotationOfDay(args: CuratedRowArgs): Promise<Rotation | null> {
    const { CURATED_LISTS } = await import('$lib/server/ai/list-sync.js');
    const groups = groupCuratedLists(CURATED_LISTS);
    if (groups.length === 0) return null;
    const watched = await loadWatchedKeys(args.sql, args.user);
    // Read once: a group whose lists are all empty costs no item queries.
    const counts = await loadListCounts();
    const synced = counts
        ? groups.filter((group) => group.lists.some((list) => (counts.get(list.id) ?? 0) > 0))
        : groups;
    if (synced.length === 0) return null;
    const itemsOf = new Map<string, Awaited<ReturnType<typeof loadGroupItems>>>();
    const overlap = new Map<string, number>();
    for (const group of synced) {
        const items = await loadGroupItems(group);
        itemsOf.set(group.id, items);
        overlap.set(group.id, watchOverlap(items, watched));
    }
    // The blend's weight is the average of the services' weights.
    const capped = synced.map((group) => Math.min(overlap.get(group.id) ?? 0, OVERLAP_CAP));
    overlap.set(MIXED_ID, capped.reduce((a, b) => a + b, 0) / capped.length);
    const blend: CuratedGroup = { id: MIXED_ID, label: MIXED_NAME, lists: [] };
    return {
        order: orderGroups([blend, ...synced], overlap, args.seed, args.day),
        itemsOf,
        watched,
    };
}

interface Qualified {
    group: CuratedGroup;
    cards: Cards;
}

/**
 * The first {@link SERVICES_CHECKED} services of the rotation with at least
 * {@link ROW_MIN_TILES} usable titles, in rotation order.
 */
async function qualifyingServices(args: CuratedRowArgs, rotation: Rotation): Promise<Qualified[]> {
    const out: Qualified[] = [];
    const services = rotation.order.filter((g) => g.id !== MIXED_ID).slice(0, SERVICES_CHECKED);
    for (const group of services) {
        const cards = await loadCuratedListCards(args.sql, args.user, args.accessCtx, group, {
            limit: ROW_MAX_TILES,
            exclude: args.exclude,
            itemsByList: rotation.itemsOf.get(group.id),
            watched: rotation.watched,
        });
        if (cards.length >= ROW_MIN_TILES) out.push({ group, cards });
    }
    return out;
}

const tilesOf = (cards: Cards, source?: string): HomeTile[] =>
    cards.map((movie) => ({
        kind: 'list' as const,
        movie,
        ...(source ? { source: source.slice(0, LABEL_MAX_CHARS) } : {}),
    }));

/**
 * Movies and series by turns, starting with the kind of the first tile; each
 * kind keeps its order, and the rest of the longer kind follows at the end.
 */
export function alternateKinds(tiles: readonly HomeTile[]): HomeTile[] {
    const kindOf = (t: HomeTile) => (t.kind === 'list' ? t.movie.mediaType : 'movie');
    if (tiles.length === 0) return [];
    const first = kindOf(tiles[0]);
    const a = tiles.filter((t) => kindOf(t) === first);
    const b = tiles.filter((t) => kindOf(t) !== first);
    const out: HomeTile[] = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (i < a.length) out.push(a[i]);
        if (i < b.length) out.push(b[i]);
    }
    return out;
}

/**
 * The blend: one title of each service in turn (rotation order), a title that
 * two services share once, then movies and series by turns
 * ({@link alternateKinds}), at most {@link ROW_MAX_TILES}. Each tile names its
 * service. Reuses the cards already loaded; null when fewer than two services
 * qualify or the blend is too short.
 */
export function mixCards(qualified: readonly Qualified[]): HomeTile[] | null {
    if (qualified.length < 2) return null;
    const seen = new Set<string>();
    const tiles: HomeTile[] = [];
    for (let i = 0; ; i++) {
        let any = false;
        for (const { group, cards } of qualified) {
            const movie = cards[i];
            if (!movie) continue;
            any = true;
            const key = curatedCardKey(movie);
            if (seen.has(key)) continue;
            seen.add(key);
            tiles.push(...tilesOf([movie], group.label));
        }
        if (!any) break;
    }
    const mixed = alternateKinds(tiles).slice(0, ROW_MAX_TILES);
    return mixed.length >= ROW_MIN_TILES ? mixed : null;
}

/**
 * The day's row, or null when no list has enough to show. Never throws.
 *
 * `choices` are the pills: the blend first (when two or more services qualify),
 * then the qualifying services in the user's rotation order. The row itself
 * (`id`, `name`, `tiles`) is the day's pick: the first candidate of the rotation
 * that qualifies, so it changes by itself from day to day.
 */
export async function buildCuratedListRow(args: CuratedRowArgs): Promise<HomeListRow | null> {
    try {
        if (args.user.isAgeRestricted) return null;
        const rotation = await rotationOfDay(args);
        if (!rotation) return null;
        const qualified = await qualifyingServices(args, rotation);
        if (qualified.length === 0) return null;
        const mixed = mixCards(qualified);
        const choices: HomeListChoice[] = [
            ...(mixed ? [{ id: MIXED_ID, name: MIXED_NAME }] : []),
            ...qualified.map(({ group }) => ({
                id: group.id,
                name: group.label.slice(0, LABEL_MAX_CHARS),
            })),
        ];
        const pickId = rotation.order.find(
            (g) =>
                (g.id === MIXED_ID && mixed !== null) || qualified.some((q) => q.group.id === g.id),
        )?.id;
        if (pickId === MIXED_ID && mixed) {
            return { id: MIXED_ID, name: MIXED_NAME, tiles: mixed, choices };
        }
        const pick = qualified.find((q) => q.group.id === pickId) ?? qualified[0];
        return {
            id: pick.group.id,
            name: pick.group.label.slice(0, LABEL_MAX_CHARS),
            tiles: tilesOf(pick.cards),
            choices,
        };
    } catch (err) {
        logger.debug('Curated list row unavailable', {
            error: err instanceof Error ? err.message : String(err),
        });
        return null;
    }
}

/** What an on-demand choice needs. The top row's titles are not left out here. */
export type ChoiceArgs = Omit<CuratedRowArgs, 'exclude'>;

/**
 * The tiles of one pill, for the endpoint: a service id, or {@link MIXED_ID}.
 * `'unknown'` for an id that is no group; an empty list is a valid answer.
 * Throws on a failing read (the caller decides what that means).
 */
export async function loadChoiceTiles(
    args: ChoiceArgs,
    choiceId: string,
): Promise<{ name: string; tiles: HomeTile[] } | 'unknown'> {
    const full: CuratedRowArgs = { ...args, exclude: new Set() };
    if (choiceId === MIXED_ID) {
        const rotation = await rotationOfDay(full);
        if (!rotation) return { name: MIXED_NAME, tiles: [] };
        const mixed = mixCards(await qualifyingServices(full, rotation));
        return { name: MIXED_NAME, tiles: mixed ?? [] };
    }
    const { CURATED_LISTS } = await import('$lib/server/ai/list-sync.js');
    const group = groupCuratedLists(CURATED_LISTS).find((g) => g.id === choiceId);
    if (!group) return 'unknown';
    const cards = await loadCuratedListCards(args.sql, args.user, args.accessCtx, group, {
        limit: ROW_MAX_TILES,
    });
    return { name: group.label.slice(0, LABEL_MAX_CHARS), tiles: tilesOf(cards) };
}

export { curatedCardKey };

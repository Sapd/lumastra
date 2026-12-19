// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Cards for the curated lists (the mdblist-backed lists the Trending page and
 * `/api/v1/lists/{id}` serve), access-scoped for one user.
 *
 * The same rules as the list endpoint: availability comes from the TMDB /
 * internal-id lookups behind the user's access boundary, a title outside it is
 * dropped, and a title that is not in the library is shown only when
 * `accessCtx.showUnavailableMedia` is on. On top of that, a requestable title
 * becomes a card only for a user who may request, and only when the request
 * page is configured (a dead Request button is worse than no card).
 *
 * Order: library titles the user has not finished first, then requestable
 * ones; movies and series alternate within each part. Lists are used as
 * {@link CuratedGroup groups}: one service's movies and shows read as one list.
 *
 * @module server/assistant/curated-list-cards
 */

import type postgres from 'postgres';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
import { config } from '$lib/server/config';
import type { UserContext } from '$lib/server/types.js';
import { Logger } from '$lib/server/utils/logger';
import {
    searchAccessBoundary,
    type SearchAccessContext,
} from '$lib/server/utils/search-access-context.js';
import { getPrimaryExternalIdProvider } from '$lib/server/utils/provider-config.js';
import {
    filterAccessibleMediaIds,
    restrictedAccess,
    unrestrictedAccess,
} from '$lib/server/utils/media-access-batch.js';
import { getWatchedItems } from '$lib/server/database/queries/user-watch-history.queries.js';
import type { AvailabilityRow } from '$lib/server/database/queries/for-you-helpers.queries.js';
import type { CachedListItem } from '$lib/server/ai/list-sync.js';
import { safeHttpBase } from '$lib/shared/safe-http-base.js';
import { toMovieOrSeries } from '$lib/shared/media-type-domain';
import { getExternalIdFor } from '$lib/utils/external-ids.js';
import { UUID_RE } from '$lib/utils/id-patterns.js';
import {
    findCuratedGroup,
    groupCuratedLists,
    groupSourceListIds,
    interleave,
    type CuratedGroup,
} from './curated-list-groups.js';
import { untrustedInline } from './assistant-tools/untrusted-text.js';

export {
    findCuratedGroup,
    groupCuratedLists,
    groupSourceListIds,
    interleave,
    type CuratedGroup,
} from './curated-list-groups.js';

const logger = Logger.for('CuratedListCards');

/** Items read per list, like the list endpoint's cache window. */
const ITEMS_PER_LIST = 50;
const DEFAULT_LIMIT = 12;
const TITLE_MAX_CHARS = 120;

/** `<primary id>:<movie|tv>`: how list rows and the watched set are keyed. */
const itemKey = (extId: string, mediaType: string): string => `${extId}:${mediaType}`;

export interface CuratedListSummary {
    /** The group id: pass it to {@link loadCuratedListCards}. */
    id: string;
    /** What the group is called, without emoji. */
    name: string;
    itemCount: number;
}

/** The groups the definitions make, and each one's synced item count. */
async function loadGroups(): Promise<{ groups: CuratedGroup[]; counts: Map<string, number> }> {
    const { CURATED_LISTS } = await import('$lib/server/ai/list-sync.js');
    const groups = groupCuratedLists(CURATED_LISTS);
    return { groups, counts: (await loadListCounts()) ?? new Map() };
}

/** Synced item count per list id; null when the cache cannot be read. */
export async function loadListCounts(): Promise<Map<string, number> | null> {
    const { getCachedLists } = await import('$lib/server/ai/list-sync.js');
    try {
        const cached = await getCachedLists();
        return new Map(cached.map((list) => [list.list_id, Number(list.item_count) || 0]));
    } catch {
        return null;
    }
}

/** The curated lists as groups, in definition order. */
export async function listCuratedLists(): Promise<CuratedListSummary[]> {
    const { groups, counts } = await loadGroups();
    return groups.map((group) => ({
        id: group.id,
        name: group.label,
        itemCount: group.lists.reduce((sum, list) => sum + (counts.get(list.id) ?? 0), 0),
    }));
}

/** The group a list id, group id, label or list name stands for. */
export async function resolveCuratedGroup(query: string): Promise<CuratedGroup | null> {
    const { groups } = await loadGroups();
    return findCuratedGroup(groups, query);
}

/** The cached items of every list of `group` (its source lists), by list id. */
export async function loadGroupItems(group: CuratedGroup): Promise<Map<string, CachedListItem[]>> {
    const { getCachedListItems } = await import('$lib/server/ai/list-sync.js');
    const out = new Map<string, CachedListItem[]>();
    for (const id of groupSourceListIds(group)) {
        out.set(id, await getCachedListItems(id, ITEMS_PER_LIST).catch(() => []));
    }
    return out;
}

/** `<tmdb id>:<movie|tv>` of everything the user has watched; empty when it cannot be read. */
export async function loadWatchedKeys(sql: postgres.Sql, user: UserContext): Promise<Set<string>> {
    try {
        const rows = await getWatchedItems.all(sql, {
            userId: user.userId,
            // The user's OWN watched ids, only compared against list rows that already
            // passed the access boundary; no title or id of it is ever shown.
            // eslint-disable-next-line callback-safety/no-unrestricted-access-outside-allowlist
            access: unrestrictedAccess(),
        });
        return new Set(rows.map((row) => itemKey(row.tmdb_id, row.media_type)));
    } catch (err) {
        logger.debug('Watched titles unavailable', {
            error: err instanceof Error ? err.message : String(err),
        });
        return new Set();
    }
}

/** How many of the group's titles the user has watched. */
export function watchOverlap(
    itemsByList: ReadonlyMap<string, readonly CachedListItem[]>,
    watched: ReadonlySet<string>,
): number {
    const seen = new Set<string>();
    for (const items of itemsByList.values()) {
        for (const item of items) {
            const key = itemKey(item.primary_ext_id, item.media_type);
            if (watched.has(key)) seen.add(key);
        }
    }
    return seen.size;
}

/** Availability of list rows behind the user's access boundary (as the list endpoint does it). */
async function lookupAvailability(
    sql: postgres.Sql,
    accessCtx: SearchAccessContext,
    items: readonly CachedListItem[],
): Promise<Map<string, AvailabilityRow>> {
    const { lookupAvailabilityByTmdbIds, lookupAvailabilityByInternalIds } =
        await import('$lib/server/database/queries/for-you-helpers.queries.js');
    const boundary = searchAccessBoundary(accessCtx);
    let map = new Map<string, AvailabilityRow>();
    try {
        const numeric = items.filter((i) => /^\d+$/.test(i.primary_ext_id));
        if (numeric.length > 0) {
            map = await lookupAvailabilityByTmdbIds(
                sql,
                numeric.map((i) => i.primary_ext_id),
                boundary,
            );
        }
        const rest = items.filter(
            (i) => !/^\d+$/.test(i.primary_ext_id) && UUID_RE.test(i.internal_id),
        );
        if (rest.length > 0) {
            const byInternal = await lookupAvailabilityByInternalIds(
                sql,
                rest.map((i) => i.internal_id),
                boundary,
            );
            for (const item of rest) {
                const row = byInternal.get(item.internal_id);
                if (row) {
                    map.set(itemKey(item.primary_ext_id, item.media_type), {
                        ...row,
                        primary_ext_id: item.primary_ext_id,
                    });
                }
            }
        }
    } catch (err) {
        // Restrictive default: nothing is known to be available.
        logger.warn('Availability lookup failed for curated list', {
            error: err instanceof Error ? err.message : String(err),
        });
        return new Map();
    }
    return map;
}

export interface LoadCuratedCardsOptions {
    /** Cards returned at most; default 12. */
    limit?: number;
    /** Keep titles the user has watched, after the others. Default: leave them out. */
    includeWatched?: boolean;
    /** Card keys (see {@link curatedCardKey}) to leave out, e.g. titles shown elsewhere. */
    exclude?: ReadonlySet<string>;
    /** Already loaded by the caller, to spare queries when several groups are looked at. */
    itemsByList?: ReadonlyMap<string, readonly CachedListItem[]>;
    watched?: ReadonlySet<string>;
}

/** The key a card is deduplicated and excluded by: the internal id, else the title. */
export function curatedCardKey(movie: RecommendedMovie): string {
    return getExternalIdFor(movie.externalIds, 'internal') ?? movie.title;
}

interface Candidate {
    card: RecommendedMovie;
    mediaType: 'movie' | 'series';
    state: 'available' | 'requestable' | 'watched';
}

/** Alternates movies and series, each in list order. */
function alternate(list: readonly Candidate[]): Candidate[] {
    return interleave(
        list.filter((c) => c.mediaType === 'movie'),
        list.filter((c) => c.mediaType === 'series'),
    );
}

/**
 * The cards of one curated group, for this user. Empty for an age-restricted
 * profile or a group with nothing the user may see.
 */
export async function loadCuratedListCards(
    sql: postgres.Sql,
    user: UserContext,
    accessCtx: SearchAccessContext,
    group: CuratedGroup,
    opts: LoadCuratedCardsOptions = {},
): Promise<RecommendedMovie[]> {
    if (user.isAgeRestricted) return [];
    const limit = Math.max(1, opts.limit ?? DEFAULT_LIMIT);
    const itemsByList = opts.itemsByList ?? (await loadGroupItems(group));
    const watched = opts.watched ?? (await loadWatchedKeys(sql, user));
    const wantRequestable = accessCtx.showUnavailableMedia === true && !!user.hasRequestPermission;
    const requestBase = safeHttpBase(config.PUBLIC_REQUESTURL);
    const provider = getPrimaryExternalIdProvider();

    // Every list of the group in turn, a title that is on two lists once.
    const seenItem = new Set<string>();
    const items: CachedListItem[] = [];
    for (const list of itemsByList.values()) {
        for (const item of list) {
            const key = itemKey(item.primary_ext_id, item.media_type);
            if (seenItem.has(key)) continue;
            seenItem.add(key);
            items.push(item);
        }
    }
    if (items.length === 0) return [];

    const availability = await lookupAvailability(sql, accessCtx, items);
    // Only rows the access boundary returned count; the library-group and age
    // gate then runs once more over their ids, as the list endpoint does.
    const known = items.filter((item) =>
        availability.has(itemKey(item.primary_ext_id, item.media_type)),
    );
    let allowed: Set<string> | null = null;
    if (accessCtx.deniedGroupIds || accessCtx.ageRating) {
        const ids = known.flatMap((item) => {
            const id = availability.get(itemKey(item.primary_ext_id, item.media_type))?.internal_id;
            return id ? [id] : [];
        });
        try {
            allowed = await filterAccessibleMediaIds(
                sql,
                ids,
                restrictedAccess({
                    deniedGroupIds: accessCtx.deniedGroupIds ?? [],
                    maxAgeRating: accessCtx.ageRating?.maxAgeRating ?? null,
                    allowUnrated: accessCtx.ageRating?.allowUnrated ?? true,
                }),
            );
        } catch {
            return [];
        }
    }

    const candidates: Candidate[] = [];
    for (const item of known) {
        const key = itemKey(item.primary_ext_id, item.media_type);
        const row = availability.get(key);
        if (!row) continue;
        const internalId = row.internal_id ?? item.internal_id;
        if (allowed && row.internal_id && !allowed.has(row.internal_id)) continue;
        const mediaType = toMovieOrSeries(item.media_type);
        const title = untrustedInline(item.title, TITLE_MAX_CHARS);
        if (!mediaType || !title) continue;
        const isAvailable = row.is_available === true;
        if (!isAvailable && !(wantRequestable && row.can_request === true && requestBase)) continue;
        // A request link needs the provider id.
        if (!isAvailable && !item.primary_ext_id) continue;
        const card: RecommendedMovie = {
            externalIds: {
                ...(row.internal_id ? { internal: internalId } : {}),
                ...(item.primary_ext_id ? { [provider]: item.primary_ext_id } : {}),
            },
            title,
            mediaType,
            overview: row.overview ?? item.overview ?? '',
            genres: [],
            ...(row.rt_critic ? { rtRating: row.rt_critic } : {}),
            isAvailable,
            canRequest: !isAvailable,
            actionUrl: isAvailable
                ? `/watch/${internalId}`
                : `${requestBase}/${item.media_type}/${item.primary_ext_id}`,
            actionType: isAvailable ? 'watch' : 'request',
        };
        if (opts.exclude?.has(curatedCardKey(card))) continue;
        const state = !isAvailable ? 'requestable' : watched.has(key) ? 'watched' : 'available';
        if (state === 'watched' && !opts.includeWatched) continue;
        candidates.push({ card, mediaType, state });
    }

    const part = (state: Candidate['state']): Candidate[] =>
        alternate(candidates.filter((c) => c.state === state));
    const seenCard = new Set<string>();
    return [...part('available'), ...part('requestable'), ...part('watched')]
        .map((c) => c.card)
        .filter((card) => {
            const key = curatedCardKey(card);
            if (seenCard.has(key)) return false;
            seenCard.add(key);
            return true;
        })
        .slice(0, limit);
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Which search categories (filter chips) a user can search: the core catalog
 * always, every other source only when `/api/search/available-categories` says
 * it has content for this user (Kavita, Audiobookshelf, Seerr, Live TV
 * permission, …). Shared by the ⌘F overlay and the homepage box so both offer
 * the same chips.
 */

import type { AvailableCategories } from '$lib/types/search';
import { getSearchCategories, type SearchCategory } from '$lib/constants/search-categories';
import * as contentApi from '$lib/api/content';

/** Every category the overlay can search (used until the answer is loaded). */
const ALL_CATEGORY_KEYS = [
    'tvchannel',
    'movie',
    'tv',
    'episode',
    'book',
    'manga',
    'comic',
    'audiobook',
    'music',
    'anfragen',
    'home_video',
    'training',
    'educational',
    'personal',
] as const;

/**
 * @param available the answer of the available-categories endpoint, or null
 *   while it is not loaded (every chip shows, to avoid a flash of missing ones)
 * @param liveTv Live TV is on and the user may watch it (the program guide chip)
 */
export function searchableCategoryKeys(
    available: AvailableCategories | null,
    liveTv: boolean,
): Set<string> {
    if (!available) {
        const all = new Set<string>(ALL_CATEGORY_KEYS);
        if (liveTv) all.add('livetv_program');
        return all;
    }
    const keys = new Set<string>(['movie', 'tv', 'episode']);
    if (available.tvchannel) keys.add('tvchannel');
    // Programs are a separate parallel search (searchPrograms), gated on the
    // user's Live TV permission rather than on the available-categories answer.
    if (liveTv) keys.add('livetv_program');
    if (available.book) keys.add('book');
    if (available.manga) keys.add('manga');
    if (available.comic) keys.add('comic');
    if (available.audiobook) keys.add('audiobook');
    if (available.music) keys.add('music');
    if (available.anfragen) keys.add('anfragen');
    if (available.home_video) keys.add('home_video');
    if (available.training) keys.add('training');
    if (available.educational) keys.add('educational');
    if (available.personal) keys.add('personal');
    return keys;
}

/** The core catalog categories lead the chip row, in this order. */
const DISPLAY_PRIORITY = ['movie', 'tv', 'episode'];

/** The chips for a set of searchable categories: core ones first, the rest in the constants' order. */
export function displayCategoriesFor(keys: ReadonlySet<string>): SearchCategory[] {
    const rank = (key: string): number => {
        const index = DISPLAY_PRIORITY.indexOf(key);
        return index === -1 ? Number.MAX_SAFE_INTEGER : index;
    };
    return getSearchCategories()
        .filter((cat) => keys.has(cat.key))
        .sort((a, b) => rank(a.key) - rank(b.key));
}

// ── Available categories, cached for all users of the module ───────────────

const CACHE_DURATION_MS = 5 * 60 * 1000;
let cache: AvailableCategories | null = null;
let cacheTime = 0;
let inFlight: Promise<AvailableCategories | null> | null = null;

/** The available categories, from a five-minute cache; null when the request fails. */
export function loadAvailableCategories(): Promise<AvailableCategories | null> {
    if (cache && Date.now() - cacheTime <= CACHE_DURATION_MS) return Promise.resolve(cache);
    if (inFlight) return inFlight;
    inFlight = (async () => {
        try {
            const { data } = await contentApi.getAvailableCategories();
            if (!data) return cache;
            cache = data as unknown as AvailableCategories;
            cacheTime = Date.now();
            return cache;
        } catch (error) {
            console.warn('Failed to load available categories:', error);
            return cache;
        } finally {
            inFlight = null;
        }
    })();
    return inFlight;
}

/** For tests: forget the cached answer. */
export function resetAvailableCategoriesCache(): void {
    cache = null;
    cacheTime = 0;
    inFlight = null;
}

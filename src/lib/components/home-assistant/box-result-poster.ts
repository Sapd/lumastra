// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Which picture a result row (or an episode row of the drill-in) shows, and the
 * colour that holds its place until the picture has loaded. Pure: no DOM.
 *
 * The smallest named preset ("thumb", 250 px wide) is requested, which is still
 * sharp at the 40-64 px a row draws on a 2x display; there is no smaller one.
 */

import { pickVariantUrl } from '$lib/utils/image-utils.js';
import { getCatalogPosterUrl } from '$lib/utils/image-utils.js';
import { url } from '$lib/paths';
import type { SearchResultItem } from '$lib/api/content';

export interface RowPoster {
    /** Image URL, or '' when the item has no picture to ask for. */
    src: string;
    /** The image's dominant colour (`#rrggbb`) from the API, when it gave one. */
    color: string | undefined;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** The API's dominant colour, only when it is a plain hex value (it ends up in a style). */
export function safeColor(color: string | undefined): string | undefined {
    return color && HEX_COLOR.test(color) ? color : undefined;
}

/** Video kinds whose catalog poster can be asked for by id when the row carries none. */
const POSTER_BY_ID = new Set(['series', 'movie']);

export function resultPoster(item: SearchResultItem): RowPoster {
    const descriptor = item.images.poster ?? item.images.thumb ?? item.images.primary;
    if (descriptor) {
        return {
            src: url(pickVariantUrl(descriptor, 'thumb')),
            color: safeColor(descriptor.placeholder?.color),
        };
    }
    // No poster on the row: an episode borrows its series' art, a series or movie
    // that came back without images asks the catalog once (an error keeps the
    // placeholder, see ResultPoster).
    if (item.type === 'episode') {
        const seriesId = item.context?.series?.catalogId;
        if (seriesId) {
            return { src: getCatalogPosterUrl(seriesId, { size: 'thumb' }), color: undefined };
        }
    } else if (POSTER_BY_ID.has(item.type) && item.catalogId) {
        return { src: getCatalogPosterUrl(item.catalogId, { size: 'thumb' }), color: undefined };
    }
    return { src: '', color: undefined };
}

/** The 16:9 still of an episode row, or '' when it has none. */
export function episodeStill(item: SearchResultItem): RowPoster {
    const descriptor = item.images.thumb ?? item.images.backdrop;
    if (!descriptor) return { src: '', color: undefined };
    return {
        src: url(pickVariantUrl(descriptor, 'thumb')),
        color: safeColor(descriptor.placeholder?.color),
    };
}

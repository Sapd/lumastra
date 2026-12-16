// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Which Seerr search hits must not be offered as requestable.
 *
 * Seerr reports a result's availability in `mediaInfo.status` (MediaStatus:
 * 1 unknown, 2 pending, 3 processing, 4 partially available, 5 available,
 * 6 blocklisted, 7 deleted); `mediaInfo` is absent for titles Seerr has never
 * seen.
 */

import { tmdbOwnedKey } from '$lib/server/database/queries/availability.queries.js';

const SEERR_PENDING = 2;
const SEERR_PROCESSING = 3;
const SEERR_PARTIALLY_AVAILABLE = 4;
const SEERR_AVAILABLE = 5;

export interface RequestSearchCandidate {
    /** TMDB id. */
    id: number;
    mediaType: string;
    status?: number;
    mediaInfo?: { status?: number };
}

/** The Seerr availability status of a search hit. */
export function seerrSearchStatus(
    item: Pick<RequestSearchCandidate, 'status' | 'mediaInfo'>,
): number | undefined {
    return item.mediaInfo?.status ?? item.status;
}

export function isRequestableMediaType(mediaType: string): mediaType is 'movie' | 'tv' {
    return mediaType === 'movie' || mediaType === 'tv';
}

/**
 * Seerr's own "available" always hides a title. A movie the library owns is
 * hidden. A series the library owns stays when Seerr reports an open request
 * or partial availability (2, 3, 4), so the request state and the missing
 * seasons remain visible.
 */
export function isExcludedFromRequestSearch(
    candidate: { mediaType: string; status?: number },
    libraryHasFiles: boolean,
): boolean {
    if (candidate.status === SEERR_AVAILABLE) return true;
    if (!libraryHasFiles) return false;
    if (candidate.mediaType === 'tv') {
        return !(
            candidate.status === SEERR_PENDING ||
            candidate.status === SEERR_PROCESSING ||
            candidate.status === SEERR_PARTIALLY_AVAILABLE
        );
    }
    return true;
}

export function filterRequestSearchResults<T extends RequestSearchCandidate>(
    results: readonly T[],
    ownedKeys: ReadonlySet<string>,
): T[] {
    return results.filter(
        (item) =>
            !isExcludedFromRequestSearch(
                { mediaType: item.mediaType, status: seerrSearchStatus(item) },
                ownedKeys.has(tmdbOwnedKey(item.id, item.mediaType)),
            ),
    );
}

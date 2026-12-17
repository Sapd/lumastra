// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Pure ranking for `similar_to`: the metadata path (no usable vector) and the
 * "unwatched first" ordering shared by both paths.
 *
 * @module server/assistant/assistant-tools/similar-ranking
 */

import { isContentTag, normalizeTag } from '../assistant-dossier/narrative.js';
import type { MetadataCandidateRow } from '../../database/queries/assistant-similar.queries.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';

/** Genres that mark a title for a younger audience than its other labels suggest. */
const FAMILY_GENRES = new Set(['animation', 'family', 'kids']);
/** Shared tags beyond this add nothing: four common tags already say "same territory". */
const TAG_CAP = 4;

export interface SourceLabels {
    mediaType: string;
    /** Normalised (lower case) genre names. */
    genres: string[];
    /** Normalised content tags only. */
    tags: string[];
}

/** Normalised content tags: format, release and platform tags removed. */
export function contentTags(labels: readonly string[]): string[] {
    const out = new Set<string>();
    for (const label of labels) {
        const n = normalizeTag(label);
        if (n !== '' && isContentTag(n)) out.add(n);
    }
    return [...out];
}

function critic(row: AssistantMovieRow): number {
    const rt = row.rt_rating ?? null;
    if (rt !== null) return Number(rt);
    const imdb = row.imdb_rating ?? null;
    return imdb !== null ? Number(imdb) * 10 : -1;
}

export interface RankedCandidate {
    row: AssistantMovieRow;
    score: number;
    sharedGenres: string[];
    sharedTags: string[];
}

/**
 * Score = 0.4 * share of the source's genres + 0.5 * shared content tags
 * (capped) + 0.10 for the same media type. A title for children (animation /
 * family) that the source is not about is halved, which is what kept
 * "like Firefly" at kids' films. Ties go to the better reviewed. Candidates
 * sharing nothing are dropped.
 */
export function rankByMetadataOverlap(
    source: SourceLabels,
    candidates: readonly MetadataCandidateRow[],
): RankedCandidate[] {
    const srcGenres = new Set(source.genres);
    const srcTags = new Set(source.tags);
    const sourceIsFamily = source.genres.some((g) => FAMILY_GENRES.has(g));
    const ranked: RankedCandidate[] = [];
    for (const row of candidates) {
        const genreNames = new Set(row.genre_names ?? []);
        const tagNames = new Set(contentTags(row.tag_names ?? []));
        const sharedGenres = [...genreNames].filter((g) => srcGenres.has(g));
        const sharedTags = [...tagNames].filter((t) => srcTags.has(t));
        if (sharedGenres.length === 0 && sharedTags.length === 0) continue;
        let score =
            0.4 * (srcGenres.size > 0 ? sharedGenres.length / srcGenres.size : 0) +
            0.5 * (Math.min(sharedTags.length, TAG_CAP) / TAG_CAP) +
            (row.media_type === source.mediaType ? 0.1 : 0);
        if (!sourceIsFamily && [...genreNames].some((g) => FAMILY_GENRES.has(g))) score *= 0.5;
        ranked.push({ row, score, sharedGenres, sharedTags });
    }
    return ranked.sort(
        (a, b) =>
            b.score - a.score ||
            critic(b.row) - critic(a.row) ||
            a.row.title.localeCompare(b.row.title),
    );
}

/**
 * Titles the user has not watched first, each group keeping its order, cut to
 * `limit`. The input must already be best-first and longer than `limit`, so
 * a watched near-twin still shows when there are too few unwatched ones.
 */
export function unwatchedFirst<T extends { watched?: boolean | null }>(
    rows: readonly T[],
    limit: number,
): T[] {
    return [...rows.filter((r) => !r.watched), ...rows.filter((r) => r.watched)].slice(0, limit);
}

/** Titles within the length limit; unknown lengths stay (better than dropping a good match). */
export function withinRuntime<T extends { runtime_minutes?: number | null }>(
    rows: T[],
    maxMinutes?: number,
): T[] {
    if (!maxMinutes) return rows;
    return rows.filter((row) => row.runtime_minutes == null || row.runtime_minutes <= maxMinutes);
}

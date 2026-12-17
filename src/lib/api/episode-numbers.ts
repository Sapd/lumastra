// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Season and episode numbers of matching episodes (`GET /api/search/episodes`).
 * The main search does not carry them for every episode; the ids are the same,
 * so the homepage box merges them in (see home-assistant/box-search.ts).
 */
import { z } from 'zod';
import { apiGet } from './client.js';

const EpisodeNumbersResponseSchema = z.object({
    items: z.array(
        z.object({
            id: z.string(),
            seasonNumber: z.number().nullable().optional(),
            episodeNumber: z.number().nullable().optional(),
        }),
    ),
});
export type EpisodeNumbers = z.infer<typeof EpisodeNumbersResponseSchema>['items'][number];

export function searchEpisodeNumbers(
    query: string,
    options?: { limit?: number; signal?: AbortSignal },
) {
    return apiGet('/api/search/episodes', EpisodeNumbersResponseSchema, {
        params: { q: query, limit: options?.limit },
        signal: options?.signal,
    });
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { EpisodeNumbersResponseSchema } from './episode-numbers';

describe('EpisodeNumbersResponseSchema', () => {
    // The client checks responses with `.strict()` at the top level (toStrict in
    // client.ts), and strict builds throw on an undeclared field: the episode
    // numbers were then dropped on preprod.
    it('accepts the real response shape, page block included, under the strict check', () => {
        const response = {
            items: [
                {
                    id: 'e1',
                    seriesId: 's1',
                    seasonNumber: 2,
                    episodeNumber: 8,
                    title: 'Harbour Night',
                    relevanceScore: 0.9,
                },
            ],
            page: { limit: 50, offset: 0, total: 1, hasMore: false },
        };
        const parsed = EpisodeNumbersResponseSchema.strict().safeParse(response);
        expect(parsed.success).toBe(true);
        expect(parsed.data?.items[0]).toMatchObject({ seasonNumber: 2, episodeNumber: 8 });
    });
});

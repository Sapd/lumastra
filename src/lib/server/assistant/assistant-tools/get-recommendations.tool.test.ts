// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Unit tests for the `get_recommendations` assistant tool.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { toUserId } from '$lib/shared/user-id.js';
import { getRecommendationsTool } from './get-recommendations.tool.js';
import type { AssistantToolContext } from './types.js';
import type { AssistantMovieSimilarityRow } from '../../database/queries/assistant-rag.queries.js';
import type { UserRatingFullRow } from '../../database/queries/user-ratings.queries.js';

const TEST_USER_ID = toUserId('aaaaaaaa-0000-0000-0000-000000000001');

vi.mock('../../database/queries/assistant-rag.queries.js', () => ({
    findRelevantMediaByVector: vi.fn(),
}));
vi.mock('../../database/queries/user-ratings.queries.js', () => ({
    getUserRatingsFullMetadata: { all: vi.fn() },
}));
vi.mock('../../database/queries/user-watch-history.queries.js', () => ({
    getRecentWatchedWithTitles: { all: vi.fn() },
}));
vi.mock('./personal-next-up.js', () => ({ loadPersonalNextUp: vi.fn() }));

import { findRelevantMediaByVector } from '../../database/queries/assistant-rag.queries.js';
import { getUserRatingsFullMetadata } from '../../database/queries/user-ratings.queries.js';
import { getRecentWatchedWithTitles } from '../../database/queries/user-watch-history.queries.js';
import { loadPersonalNextUp } from './personal-next-up.js';
import { assistantTestUser } from './test-context.js';

function makeCtx(embedSpy?: (t: string) => Promise<string>): AssistantToolContext {
    return {
        sql: {} as never,
        userId: TEST_USER_ID,
        userIsAdmin: false,
        user: assistantTestUser(),
        writesAllowed: false,
        accessCtx: {
            username: 'alice',
            deniedGroupIds: null,
            ageRating: null,
            liveTvAllowed: true,
            showUnavailableMedia: true,
        },
        embedQuery: embedSpy ?? (async () => '[0]'),
    };
}

const liked = [
    { primary_ext_id: '1', media_type: 'movie', title: 'Haze', rating: 9 },
] as unknown as UserRatingFullRow[];

const candidates = [
    // already rated -> must be excluded
    {
        primary_ext_id: '1',
        media_type: 'movie',
        title: 'Haze',
        similarity: 0.05,
    },
    {
        primary_ext_id: '2',
        media_type: 'movie',
        title: 'Collateral',
        similarity: 0.1,
    },
] as unknown as AssistantMovieSimilarityRow[];

describe('getRecommendationsTool', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getRecentWatchedWithTitles.all).mockResolvedValue([]);
        vi.mocked(loadPersonalNextUp).mockResolvedValue({
            continueWatching: [],
            newEpisodes: [],
            rows: [],
        });
    });

    it('seeds the search from the user taste and excludes already-rated titles', async () => {
        const embed = vi.fn(async (_t: string) => '[0,0]');
        vi.mocked(getUserRatingsFullMetadata.all).mockResolvedValue(liked);
        vi.mocked(findRelevantMediaByVector).mockResolvedValue(candidates);

        const result = await getRecommendationsTool.execute({}, makeCtx(embed));

        // Seed mentions the liked title.
        expect(embed.mock.calls[0][0]).toContain('Haze');
        // "Haze" (already rated) excluded; "Collateral" kept.
        const titles = result.media?.map((m) => m.title);
        expect(titles).toEqual(['Collateral']);
    });

    it('uses the mood when provided', async () => {
        const embed = vi.fn(async (_t: string) => '[0,0]');
        vi.mocked(getUserRatingsFullMetadata.all).mockResolvedValue([]);
        vi.mocked(findRelevantMediaByVector).mockResolvedValue([candidates[1]]);

        await getRecommendationsTool.execute({ mood: 'cozy' }, makeCtx(embed));
        expect(embed.mock.calls[0][0]).toContain('cozy');
    });

    it('cold-start (no ratings) still returns recommendations', async () => {
        vi.mocked(getUserRatingsFullMetadata.all).mockResolvedValue([]);
        vi.mocked(findRelevantMediaByVector).mockResolvedValue([candidates[1]]);
        const result = await getRecommendationsTool.execute({}, makeCtx());
        expect(result.media).toHaveLength(1);
        expect(result.media?.[0].title).toBe('Collateral');
    });

    it('passes the media-type scope through to the vector search', async () => {
        vi.mocked(getUserRatingsFullMetadata.all).mockResolvedValue([]);
        vi.mocked(findRelevantMediaByVector).mockResolvedValue([]);
        await getRecommendationsTool.execute({ mediaType: 'tv' }, makeCtx());
        expect(vi.mocked(findRelevantMediaByVector).mock.calls[0][1].mediaTypes).toEqual(['tv']);
    });

    it('excludes watched titles by default', async () => {
        vi.mocked(getUserRatingsFullMetadata.all).mockResolvedValue([]);
        vi.mocked(findRelevantMediaByVector).mockResolvedValue([]);
        await getRecommendationsTool.execute({}, makeCtx());
        expect(vi.mocked(findRelevantMediaByVector).mock.calls[0][1].excludeWatched).toBe(true);
    });

    it('includes watched titles when includeWatched is true', async () => {
        vi.mocked(getUserRatingsFullMetadata.all).mockResolvedValue([]);
        vi.mocked(findRelevantMediaByVector).mockResolvedValue([]);
        await getRecommendationsTool.execute({ includeWatched: true }, makeCtx());
        expect(vi.mocked(findRelevantMediaByVector).mock.calls[0][1].excludeWatched).toBe(false);
    });

    it('seeds the search from the watch history when there are no ratings', async () => {
        const embed = vi.fn(async (_t: string) => '[0,0]');
        vi.mocked(getUserRatingsFullMetadata.all).mockResolvedValue([]);
        vi.mocked(getRecentWatchedWithTitles.all).mockResolvedValue([
            { title: 'Quiet Orchard', tmdb_id: '1', media_type: 'tv', watched_at: new Date() },
        ] as never);
        vi.mocked(findRelevantMediaByVector).mockResolvedValue([candidates[1]]);
        await getRecommendationsTool.execute({}, makeCtx(embed));
        expect(embed.mock.calls[0][0]).toContain('Quiet Orchard');
    });

    it('puts the next-up episodes of the user first, with their cards and a lead-with-them note', async () => {
        vi.mocked(getUserRatingsFullMetadata.all).mockResolvedValue([]);
        vi.mocked(findRelevantMediaByVector).mockResolvedValue([candidates[1]]);
        const episodeRow = {
            media_id: 's1',
            media_type: 'tv',
            title: 'Moon Dock',
            episode: { id: 'e1', seasonNumber: 2, episodeNumber: 5, title: 'Tide' },
        };
        vi.mocked(loadPersonalNextUp).mockResolvedValue({
            continueWatching: [{ ref: 'episode:e1', series: 'Moon Dock', code: 'S02E05' }],
            newEpisodes: [],
            rows: [episodeRow as never],
        });
        const result = await getRecommendationsTool.execute({}, makeCtx());
        const out = JSON.parse(result.summaryForModel) as {
            forYou: { continueWatching: { code: string }[] };
            forYouNote: string;
        };
        expect(out.forYou.continueWatching[0].code).toBe('S02E05');
        expect(out.forYouNote).toContain('FIRST');
        expect(Object.keys(JSON.parse(result.summaryForModel))[0]).toBe('forYou');
        expect(result.media?.map((m) => m.title)).toEqual(['Moon Dock', 'Collateral']);
    });

    it('does not read next-up for a mood request', async () => {
        vi.mocked(getUserRatingsFullMetadata.all).mockResolvedValue([]);
        vi.mocked(findRelevantMediaByVector).mockResolvedValue([]);
        await getRecommendationsTool.execute({ mood: 'cozy' }, makeCtx());
        expect(loadPersonalNextUp).not.toHaveBeenCalled();
    });
});

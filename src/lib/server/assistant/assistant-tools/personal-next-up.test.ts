// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { toUserId } from '$lib/shared/user-id.js';
import type { AssistantToolContext } from './types.js';
import { assistantTestUser } from './test-context.js';

vi.mock('../../database/queries/series-progress.queries.js', () => ({
    listSeriesInProgress: vi.fn(),
    resolveSeriesProgress: vi.fn(),
    listSeriesFollow: vi.fn(async () => new Map()),
}));
vi.mock('../../database/queries/recent-unwatched-episodes.queries.js', () => ({
    listRecentUnwatchedEpisodes: vi.fn(),
}));
vi.mock('../../utils/excluded-series.js', () => ({
    getExcludedSeriesKeys: vi.fn(async () => ({ itemIds: new Set(['muted-series']) })),
}));

import {
    listSeriesInProgress,
    resolveSeriesProgress,
} from '../../database/queries/series-progress.queries.js';
import { listRecentUnwatchedEpisodes } from '../../database/queries/recent-unwatched-episodes.queries.js';
import { loadPersonalNextUp } from './personal-next-up.js';

function ctx(): AssistantToolContext {
    return {
        sql: {} as never,
        userId: toUserId('aaaaaaaa-0000-0000-0000-000000000001'),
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
        embedQuery: async () => '[0]',
    };
}

const ep = (id: string, airedRecently: boolean) => ({
    id,
    seasonNumber: 1,
    episodeNumber: 2,
    title: 'Tide',
    overview: null,
    runtimeSeconds: 1500,
    premiereDate: '2026-12-15',
    addedDate: '2026-12-16',
    airedRecently,
});

describe('loadPersonalNextUp', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(listSeriesInProgress).mockResolvedValue([]);
        vi.mocked(listRecentUnwatchedEpisodes).mockResolvedValue([]);
    });

    it('returns the next episode of a series in progress and the recently aired ones, with cards', async () => {
        vi.mocked(listSeriesInProgress).mockResolvedValue(['s1']);
        vi.mocked(resolveSeriesProgress).mockResolvedValue({
            seriesId: 's1',
            seriesTitle: 'Moon Dock',
            next: {
                id: 'n1',
                seasonNumber: 10,
                episodeNumber: 5,
                title: 'Low Tide',
                runtimeSeconds: 1300,
                premiereDate: null,
                resumePositionSeconds: null,
            },
        } as never);
        vi.mocked(listRecentUnwatchedEpisodes).mockResolvedValue([
            {
                seriesId: 's2',
                seriesTitle: 'Fresh Show',
                moreEpisodes: 0,
                episodes: [ep('r1', true)],
            },
            {
                seriesId: 's3',
                seriesTitle: 'Archive',
                moreEpisodes: 0,
                episodes: [ep('r2', false)],
            },
        ]);
        const out = await loadPersonalNextUp(ctx());
        expect(out.continueWatching).toEqual([
            { ref: 'episode:n1', series: 'Moon Dock', code: 'S10E05', title: 'Low Tide' },
        ]);
        // Back catalogue is not a "new episode".
        expect(out.newEpisodes.map((e) => e.ref)).toEqual(['episode:r1']);
        expect(out.rows.map((r) => r.episode?.id)).toEqual(['n1', 'r1']);
        expect(vi.mocked(listRecentUnwatchedEpisodes).mock.calls[0][1].excludedSeriesIds).toEqual([
            'muted-series',
        ]);
    });

    it('skips an episode that is already the continue pick', async () => {
        vi.mocked(listSeriesInProgress).mockResolvedValue(['s1']);
        vi.mocked(resolveSeriesProgress).mockResolvedValue({
            seriesId: 's1',
            seriesTitle: 'Moon Dock',
            next: {
                id: 'r1',
                seasonNumber: 1,
                episodeNumber: 2,
                title: 'Tide',
                runtimeSeconds: null,
                premiereDate: null,
            },
        } as never);
        vi.mocked(listRecentUnwatchedEpisodes).mockResolvedValue([
            {
                seriesId: 's1',
                seriesTitle: 'Moon Dock',
                moreEpisodes: 0,
                episodes: [ep('r1', true)],
            },
        ]);
        const out = await loadPersonalNextUp(ctx());
        expect(out.newEpisodes).toEqual([]);
        expect(out.rows).toHaveLength(1);
    });

    it('fails soft: a throwing read leaves that part out', async () => {
        vi.mocked(listSeriesInProgress).mockRejectedValue(new Error('boom'));
        vi.mocked(listRecentUnwatchedEpisodes).mockResolvedValue([
            {
                seriesId: 's2',
                seriesTitle: 'Fresh Show',
                moreEpisodes: 0,
                episodes: [ep('r1', true)],
            },
        ]);
        const out = await loadPersonalNextUp(ctx());
        expect(out.continueWatching).toEqual([]);
        expect(out.newEpisodes).toHaveLength(1);
    });

    it('leaves out the new episodes of a series the user dropped', async () => {
        const q = await import('../../database/queries/series-progress.queries.js');
        vi.mocked(listSeriesInProgress).mockResolvedValue([]);
        vi.mocked(q.listSeriesFollow).mockResolvedValueOnce(new Map([['s9', 'lapsed']]) as never);
        vi.mocked(listRecentUnwatchedEpisodes).mockResolvedValue([
            {
                seriesId: 's9',
                seriesTitle: 'Old Habit',
                moreEpisodes: 0,
                episodes: [ep('d1', true)],
            },
            {
                seriesId: 's2',
                seriesTitle: 'Fresh Show',
                moreEpisodes: 0,
                episodes: [ep('r1', true)],
            },
        ]);
        const out = await loadPersonalNextUp(ctx());
        expect(out.newEpisodes.map((e) => e.ref)).toEqual(['episode:r1']);
    });
});

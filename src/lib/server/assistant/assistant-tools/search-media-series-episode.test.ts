// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `search_media` with a text that is a series name plus an episode title
 * ("lantern quiet orbit"): the episode is the answer, the series is not "the
 * closest title". Backends mocked; invented titles.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import type { SeriesEpisodeTitleHit } from '../../database/queries/episode-search.queries.js';

const mocks = vi.hoisted(() => ({
    searchLibrary: vi.fn(),
    bySeries: vi.fn(),
    forAssistant: vi.fn(),
    trigram: vi.fn(),
}));

vi.mock('./search-library.tool.js', () => ({
    searchLibraryTool: { execute: mocks.searchLibrary },
}));
vi.mock('../../database/queries/episode-search.queries.js', () => ({
    searchEpisodesBySeriesAndTitle: mocks.bySeries,
    searchEpisodesForAssistant: mocks.forAssistant,
}));
vi.mock('../../config.js', () => ({ config: { ASSISTANT_MAX_TOOL_RESULTS: 20 } }));
vi.mock('../../database/queries/search.queries.js', () => ({ searchMediaTrigram: mocks.trigram }));

import { searchMediaTool } from './search-media.tool.js';
import { assistantTestCtx } from './test-context.js';

const series = (title: string): AssistantMovieRow =>
    ({
        media_id: `uuid-${title}`,
        primary_ext_id: '1',
        title,
        media_type: 'tv',
        is_available: true,
        can_request: false,
    }) as AssistantMovieRow;

const EP = '33333333-3333-4333-8333-333333333333';
const hit = (over: Partial<SeriesEpisodeTitleHit> = {}): SeriesEpisodeTitleHit => ({
    id: EP,
    seriesId: 'uuid-Quiet Orbit',
    seriesTitle: 'Quiet Orbit',
    seriesYear: 2004,
    seriesMetaId: '9',
    seriesMetaProvider: 'tmdb',
    seasonNumber: 2,
    episodeNumber: 4,
    title: 'Lantern',
    overview: null,
    runtimeSeconds: 2700,
    premiereDate: null,
    watched: false,
    relevanceScore: 1,
    ...over,
});

beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchLibrary.mockResolvedValue({
        summaryForModel: '{}',
        media: [series('Quiet Orbit')],
    });
    mocks.bySeries.mockResolvedValue([hit()]);
    mocks.trigram.mockResolvedValue([]);
});

describe('search_media: series name plus episode title', () => {
    it('answers with the episode, first, and drops the "not in the library" note', async () => {
        const result = await searchMediaTool.execute(
            { query: 'lantern quiet orbit' },
            assistantTestCtx(),
        );
        const d = JSON.parse(result.summaryForModel);
        expect(d.exactNameMatch).toBeUndefined();
        expect(d.nameNote).toBeUndefined();
        expect(d.episodes.results).toHaveLength(1);
        expect(d.episodes.results[0]).toMatchObject({
            series: 'Quiet Orbit',
            season: 2,
            episode: 4,
            title: 'Lantern',
        });
        expect(d.episodeNote).toContain('series name plus an episode title');
        expect(result.media?.[0].episode?.id).toBe(EP);
        expect(result.media?.map((m) => m.title)).toEqual(['Quiet Orbit', 'Quiet Orbit']);
        expect(mocks.bySeries).toHaveBeenCalledTimes(1);
        expect(mocks.bySeries.mock.calls[0][1]).toBe('lantern quiet orbit');
    });

    it('does not look for an episode when a title carries the whole name', async () => {
        await searchMediaTool.execute({ query: 'quiet orbit' }, assistantTestCtx());
        expect(mocks.bySeries).not.toHaveBeenCalled();
    });

    it('does not look for an episode for one word, or when mediaType was given', async () => {
        await searchMediaTool.execute({ query: 'lantern' }, assistantTestCtx());
        await searchMediaTool.execute(
            { query: 'lantern quiet orbit', mediaType: 'tv' },
            assistantTestCtx(),
        );
        expect(mocks.bySeries).not.toHaveBeenCalled();
    });

    it('keeps the title answer when there is no such episode or the lookup fails', async () => {
        mocks.bySeries.mockResolvedValueOnce([]);
        const none = await searchMediaTool.execute(
            { query: 'lantern quiet orbit' },
            assistantTestCtx(),
        );
        expect(JSON.parse(none.summaryForModel).episodes).toBeUndefined();

        mocks.bySeries.mockRejectedValueOnce(new Error('db down'));
        const failed = await searchMediaTool.execute(
            { query: 'lantern quiet orbit' },
            assistantTestCtx(),
        );
        expect(failed.media?.map((m) => m.title)).toEqual(['Quiet Orbit']);
    });
});

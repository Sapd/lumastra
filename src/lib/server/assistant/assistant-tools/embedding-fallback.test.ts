// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * When the embeddings provider is down, search_media's backend, similar_to and
 * get_recommendations answer from keywords or metadata instead of failing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toUserId } from '$lib/shared/user-id.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import type { AssistantToolContext } from './types.js';

vi.mock('../../database/queries/assistant-rag.queries.js', () => ({
    findRelevantMediaByVector: vi.fn(),
    searchMediaByTitle: vi.fn(),
    getAllProviderKeywords: vi.fn(),
}));
vi.mock('../../database/queries/assistant-similar.queries.js', () => ({
    findNeighboursOfStoredVector: vi.fn(),
    findMetadataCandidates: vi.fn(),
}));
vi.mock('../../database/queries/user-ratings.queries.js', () => ({
    getUserRatingsFullMetadata: { all: vi.fn() },
}));
vi.mock('./find-media.tool.js', () => ({ findMediaTool: { execute: vi.fn() } }));

import {
    findRelevantMediaByVector,
    getAllProviderKeywords,
    searchMediaByTitle,
} from '../../database/queries/assistant-rag.queries.js';
import {
    findMetadataCandidates,
    findNeighboursOfStoredVector,
} from '../../database/queries/assistant-similar.queries.js';
import { getUserRatingsFullMetadata } from '../../database/queries/user-ratings.queries.js';
import { findMediaTool } from './find-media.tool.js';
import { KEYWORD_FALLBACK_NOTE, tryEmbed } from './embedding-fallback.js';
import { getRecommendationsTool } from './get-recommendations.tool.js';
import { searchLibraryTool } from './search-library.tool.js';
import { similarToTool } from './similar-to.tool.js';
import { assistantTestCtx } from './test-context.js';

const failingEmbed = vi.fn(async (): Promise<string> => {
    throw new Error('embeddings provider down');
});
const ctx = (): AssistantToolContext =>
    assistantTestCtx({
        embedQuery: failingEmbed,
        userId: toUserId('a1ce0000-0000-4000-a000-000000000000'),
    });

function row(id: string, title: string, extra: Record<string, unknown> = {}): AssistantMovieRow {
    return {
        media_id: `uuid-${id}`,
        primary_ext_id: id,
        title,
        media_type: 'movie',
        is_available: true,
        can_request: false,
        genres: ['Drama'],
        ...extra,
    } as unknown as AssistantMovieRow;
}

beforeEach(() => vi.clearAllMocks());

describe('tryEmbed', () => {
    it('returns the embedding, or null (and logs) when the provider throws', async () => {
        const warn = vi.fn();
        const ok = assistantTestCtx({ embedQuery: async () => '[1]' });
        expect(await tryEmbed(ok, 'x')).toBe('[1]');
        const bad = assistantTestCtx({
            embedQuery: failingEmbed,
            logger: { info: vi.fn(), warn, debug: vi.fn() },
        });
        expect(await tryEmbed(bad, 'x')).toBeNull();
        expect(warn).toHaveBeenCalledOnce();
    });
});

describe('search_library without embeddings', () => {
    it('answers from the exact-title match and marks the result as keyword-only', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([row('1', 'Stromberg')]);
        const result = await searchLibraryTool.execute({ query: 'Stromberg' }, ctx());
        expect(findRelevantMediaByVector).not.toHaveBeenCalled();
        // The title search asks for more than the one best match when it is all there is.
        expect(vi.mocked(searchMediaByTitle).mock.calls[0][1].limit).toBeGreaterThan(1);
        const d = JSON.parse(result.summaryForModel);
        expect(d.results.map((r: { title: string }) => r.title)).toEqual(['Stromberg']);
        expect(d.searchMode).toBe('keyword');
        expect(d.keywordFallbackNote).toContain(KEYWORD_FALLBACK_NOTE);
        expect(result.media).toHaveLength(1);
    });

    it('does not mark a normal result', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([]);
        vi.mocked(findRelevantMediaByVector).mockResolvedValue([]);
        const result = await searchLibraryTool.execute(
            { query: 'lighthouse' },
            assistantTestCtx({ embedQuery: async () => '[0]' }),
        );
        expect(JSON.parse(result.summaryForModel).searchMode).toBeUndefined();
    });
});

describe('similar_to without embeddings', () => {
    beforeEach(() => {
        vi.mocked(findNeighboursOfStoredVector).mockResolvedValue({ hasVector: false, rows: [] });
        vi.mocked(getAllProviderKeywords).mockResolvedValue(['heist', 'dvd']);
    });

    it('ranks titles by shared genres and tags, and says it is not a similarity ranking', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([row('1', 'Fenwick')]);
        vi.mocked(findMetadataCandidates).mockResolvedValue([
            row('2', 'Harrow', { genre_names: ['drama'], tag_names: [] }),
            row('3', 'Quill', { genre_names: ['drama'], tag_names: ['heist'] }),
        ] as never);
        const result = await similarToTool.execute({ title: 'Fenwick' }, ctx());
        expect(findRelevantMediaByVector).not.toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ queryEmbeddingStr: expect.anything() }),
        );
        // Format tags never reach the query; the source's content tags do.
        expect(vi.mocked(findMetadataCandidates).mock.calls[0][1]).toMatchObject({
            genres: ['drama'],
            tags: ['heist'],
        });
        const d = JSON.parse(result.summaryForModel);
        expect(d.similarTo).toBe('Fenwick');
        expect(d.results.map((r: { title: string }) => r.title)).toEqual(['Quill', 'Harrow']);
        expect(d.searchMode).toBe('keyword');
        expect(d.keywordFallbackNote).toContain('not ranked by similarity');
    });

    it('says the source title IS in the library and whether the user has seen it', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([row('1', 'Fenwick', { watched: true })]);
        vi.mocked(findMetadataCandidates).mockResolvedValue([
            row('3', 'Quill', { genre_names: ['drama'], tag_names: ['heist'] }),
        ] as never);
        const d = JSON.parse(
            (await similarToTool.execute({ title: 'Fenwick' }, ctx())).summaryForModel,
        );
        expect(d.similarTo).toBe('Fenwick');
        expect(d.similarToInLibrary).toBe(true);
        expect(d.similarToWatched).toBe(true);
        // The user's own state is read with the title.
        expect(vi.mocked(searchMediaByTitle).mock.calls.at(-1)?.[1]).toMatchObject({
            userId: 'a1ce0000-0000-4000-a000-000000000000',
        });
    });

    it('lists well reviewed titles only when nothing shares anything, and says they are NOT similar', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([row('1', 'Fenwick')]);
        vi.mocked(findMetadataCandidates).mockResolvedValue([]);
        vi.mocked(findMediaTool.execute).mockResolvedValue({
            summaryForModel: '{}',
            media: [row('2', 'Harrow')],
        });
        const result = await similarToTool.execute({ title: 'Fenwick' }, ctx());
        const d = JSON.parse(result.summaryForModel);
        expect(d.results).toHaveLength(1);
        expect(d.keywordFallbackNote).toContain('NOT similar');
    });
});

describe('get_recommendations without embeddings', () => {
    it('falls back to the best reviewed unwatched titles, minus what the user rated', async () => {
        vi.mocked(getUserRatingsFullMetadata.all).mockResolvedValue([
            { primary_ext_id: '1', media_type: 'movie', title: 'Haze', rating: 9 },
        ] as never);
        vi.mocked(findMediaTool.execute).mockResolvedValue({
            summaryForModel: '{}',
            media: [row('1', 'Haze'), row('2', 'Collateral')],
        });
        const result = await getRecommendationsTool.execute({ mood: 'cozy' }, ctx());
        expect(findRelevantMediaByVector).not.toHaveBeenCalled();
        expect(vi.mocked(findMediaTool.execute).mock.calls[0][0]).toMatchObject({
            watched: false,
            sortBy: 'rating',
        });
        const d = JSON.parse(result.summaryForModel);
        expect(d.results.map((r: { title: string }) => r.title)).toEqual(['Collateral']);
        expect(d.searchMode).toBe('keyword');
        expect(d.keywordFallbackNote).toContain('cozy');
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * search_media and check_availability say whether the title the user NAMED was
 * found (`exactNameMatch`), so the model does not swap in a similar one.
 * Invented titles.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';

vi.mock('./search-library.tool.js', () => ({ searchLibraryTool: { execute: vi.fn() } }));
vi.mock('../../database/queries/assistant-rag.queries.js', () => ({
    searchMediaByTitle: vi.fn(),
}));

import { searchMediaByTitle } from '../../database/queries/assistant-rag.queries.js';
import { checkAvailabilityTool } from './check-availability.tool.js';
import { searchLibraryTool } from './search-library.tool.js';
import { searchMediaTool } from './search-media.tool.js';
import { assistantTestCtx } from './test-context.js';

const row = (title: string, extra: Partial<AssistantMovieRow> = {}): AssistantMovieRow =>
    ({
        media_id: `uuid-${title}`,
        primary_ext_id: title.length.toString(),
        title,
        media_type: 'tv',
        is_available: true,
        can_request: false,
        ...extra,
    }) as AssistantMovieRow;

const found = (...rows: AssistantMovieRow[]) => ({
    summaryForModel: '{}',
    media: rows,
});

beforeEach(() => vi.clearAllMocks());

describe('search_media: exactNameMatch', () => {
    it('flags a wrong show and offers a request when the user may request', async () => {
        vi.mocked(searchLibraryTool.execute).mockResolvedValue(found(row('Resurrection')));
        const result = await searchMediaTool.execute(
            { query: 'Dexter: Resurrection' },
            assistantTestCtx({ canRequest: true }),
        );
        const d = JSON.parse(result.summaryForModel);
        expect(d.exactNameMatch).toBe(false);
        expect(d.nameNote).toContain('create_request');
    });

    it('does not offer a request to a user who cannot make one', async () => {
        vi.mocked(searchLibraryTool.execute).mockResolvedValue(found(row('Resurrection')));
        const result = await searchMediaTool.execute(
            { query: 'Dexter: Resurrection' },
            assistantTestCtx({ canRequest: false }),
        );
        const d = JSON.parse(result.summaryForModel);
        expect(d.exactNameMatch).toBe(false);
        expect(d.nameNote).not.toContain('create_request');
    });

    it('adds no flag when the name is in the results', async () => {
        vi.mocked(searchLibraryTool.execute).mockResolvedValue(
            found(row('Dexter: Resurrection'), row('Dexter')),
        );
        const result = await searchMediaTool.execute(
            { query: 'Dexter: Resurrection' },
            assistantTestCtx(),
        );
        const d = JSON.parse(result.summaryForModel);
        expect(d.exactNameMatch).toBeUndefined();
        expect(d.nameNote).toBeUndefined();
    });

    it('stays silent for a description query', async () => {
        vi.mocked(searchLibraryTool.execute).mockResolvedValue(found(row('Harrow')));
        const result = await searchMediaTool.execute(
            { query: 'a quiet film about a lighthouse keeper and his dog' },
            assistantTestCtx(),
        );
        expect(JSON.parse(result.summaryForModel).exactNameMatch).toBeUndefined();
    });

    it('carries the keyword-fallback note of the backend into the answer', async () => {
        vi.mocked(searchLibraryTool.execute).mockResolvedValue({
            summaryForModel: JSON.stringify({
                searchMode: 'keyword',
                keywordFallbackNote: 'keyword results, similarity search unavailable.',
            }),
            media: [row('Harrow')],
        });
        const result = await searchMediaTool.execute({ query: 'Harrow' }, assistantTestCtx());
        const d = JSON.parse(result.summaryForModel);
        expect(d.searchMode).toBe('keyword');
        expect(d.keywordFallbackNote).toContain('similarity search unavailable');
    });
});

describe('search_media: the named title a filter removed', () => {
    it('says a watched title IS in the library when watched:false removed it', async () => {
        vi.mocked(searchLibraryTool.execute).mockResolvedValue(
            found(row('Harrow Hunt', { watched: true }), row('Quill Hunt', { watched: false })),
        );
        const result = await searchMediaTool.execute(
            { query: 'Harrow Hunt', watched: false },
            assistantTestCtx(),
        );
        const d = JSON.parse(result.summaryForModel);
        expect(d.results.map((r: { title: string }) => r.title)).toEqual(['Quill Hunt']);
        expect(d.namedTitleInLibrary).toEqual([
            { title: 'Harrow Hunt', mediaType: 'series', watched: true },
        ]);
        expect(d.namedTitleNote).toContain('IS in the library');
        expect(d.exactNameMatch).toBeUndefined();
    });

    it('does not call an emptied result "no matching titles in the library"', async () => {
        vi.mocked(searchLibraryTool.execute).mockResolvedValue(
            found(row('Harrow Hunt', { watched: true })),
        );
        const result = await searchMediaTool.execute(
            { query: 'Harrow Hunt', watched: false },
            assistantTestCtx(),
        );
        const d = JSON.parse(result.summaryForModel);
        expect(d.results).toEqual([]);
        expect(d.note).toContain('removed by them');
        expect(d.note).not.toContain('No matching titles in the accessible library');
        expect(d.namedTitleInLibrary).toHaveLength(1);
    });

    it('adds nothing when no filter removed the named title', async () => {
        vi.mocked(searchLibraryTool.execute).mockResolvedValue(found(row('Harrow Hunt')));
        const result = await searchMediaTool.execute({ query: 'Harrow Hunt' }, assistantTestCtx());
        expect(JSON.parse(result.summaryForModel).namedTitleInLibrary).toBeUndefined();
    });
});

describe('check_availability: exactNameMatch', () => {
    it('flags an empty lookup as not in the library', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([]);
        const result = await checkAvailabilityTool.execute(
            { title: 'Dexter: Resurrection' },
            assistantTestCtx({ canRequest: true }),
        );
        const d = JSON.parse(result.summaryForModel);
        expect(d.exactNameMatch).toBe(false);
        expect(d.nameNote).toContain('create_request');
    });

    it('accepts a match through the English title', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([
            row('Der Pate', { english_title: 'The Godfather' }),
        ]);
        const result = await checkAvailabilityTool.execute(
            { title: 'The Godfather' },
            assistantTestCtx(),
        );
        expect(JSON.parse(result.summaryForModel).exactNameMatch).toBeUndefined();
    });
});

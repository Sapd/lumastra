// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** `get_lists` curated kinds. Invented list names and titles only. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RecommendedMovie } from '../../../schemas/assistant-types.js';

const listCuratedLists = vi.fn();
const loadCuratedListCards = vi.fn();
const resolveCuratedGroup = vi.fn();

vi.mock('../curated-list-cards.js', () => ({
    listCuratedLists: (...a: unknown[]) => listCuratedLists(...a),
    loadCuratedListCards: (...a: unknown[]) => loadCuratedListCards(...a),
    resolveCuratedGroup: (...a: unknown[]) => resolveCuratedGroup(...a),
}));
vi.mock('./get-libraries.tool.js', () => ({ getLibrariesTool: { execute: vi.fn() } }));
vi.mock('./get-my-ratings.tool.js', () => ({ getMyRatingsTool: { execute: vi.fn() } }));
vi.mock('./get-my-requests.tool.js', () => ({ getMyRequestsTool: { execute: vi.fn() } }));
vi.mock('./get-playlist-items.tool.js', () => ({ getPlaylistItemsTool: { execute: vi.fn() } }));
vi.mock('./get-playlists.tool.js', () => ({ getPlaylistsTool: { execute: vi.fn() } }));
vi.mock('./get-watchlist.tool.js', () => ({ getWatchlistTool: { execute: vi.fn() } }));

import { getListsTool } from './lists.tool.js';
import { getListsArgsSchema } from '../../../schemas/assistant-merged-tools.js';
import { assistantTestCtx, assistantTestUser } from './test-context.js';

const ctx = assistantTestCtx({ user: assistantTestUser({ hasRequestPermission: true }) });
const card = (title: string, isAvailable: boolean): RecommendedMovie => ({
    externalIds: { internal: `id-${title}` },
    title,
    mediaType: 'movie',
    overview: '',
    genres: [],
    isAvailable,
    canRequest: !isAvailable,
    actionUrl: isAvailable ? '/watch/x' : 'https://requests.example/movie/1',
    actionType: isAvailable ? 'watch' : 'request',
});
const group = { id: 'harbour', label: 'Harbour Plus', lists: [] };
const parse = (summary: string) => JSON.parse(summary) as Record<string, unknown>;

beforeEach(() => {
    vi.clearAllMocks();
    listCuratedLists.mockResolvedValue([
        { id: 'harbour', name: 'Harbour Plus', itemCount: 12 },
        { id: 'empty', name: 'Nothing Yet', itemCount: 0 },
    ]);
    resolveCuratedGroup.mockResolvedValue(group);
    loadCuratedListCards.mockResolvedValue([
        card('Glass Orchard', true),
        card('Lantern Bay', false),
    ]);
});

describe('get_lists: curated', () => {
    it('accepts the new kinds and tells the model when to use them', () => {
        expect(getListsArgsSchema.safeParse({ kind: 'curated' }).success).toBe(true);
        expect(
            getListsArgsSchema.safeParse({ kind: 'curated_items', name: 'Harbour Plus' }).success,
        ).toBe(true);
        expect(getListsTool.description).toMatch(/curated_items with that name/);
    });

    it('curated lists the names and ids of lists that have items, without items', async () => {
        const res = await getListsTool.execute({ kind: 'curated' }, ctx);
        expect(parse(res.summaryForModel)).toMatchObject({
            ok: true,
            lists: [{ id: 'harbour', name: 'Harbour Plus', items: 12 }],
        });
        expect(res.ui).toBeUndefined();
        expect(loadCuratedListCards).not.toHaveBeenCalled();
    });

    it('curated with a name answers with that list, in one round', async () => {
        const res = await getListsTool.execute({ kind: 'curated', name: 'Harbour Plus' }, ctx);
        expect(resolveCuratedGroup).toHaveBeenCalledWith('Harbour Plus');
        expect(parse(res.summaryForModel)).toMatchObject({ ok: true, list: 'Harbour Plus' });
        expect(res.ui?.[0]).toMatchObject({ type: 'cards' });
    });

    it('curated_items needs a name', async () => {
        const res = await getListsTool.execute({ kind: 'curated_items' }, ctx);
        expect(parse(res.summaryForModel).reason).toBe('missing_name');
        expect(loadCuratedListCards).not.toHaveBeenCalled();
    });

    it('curated_items answers with cards, library titles and requestable ones marked', async () => {
        const res = await getListsTool.execute(
            { kind: 'curated_items', name: 'harbour plus' },
            ctx,
        );
        expect(resolveCuratedGroup).toHaveBeenCalledWith('harbour plus');
        // Same access rules: the loader gets this request's user and access context.
        expect(loadCuratedListCards).toHaveBeenCalledWith(
            ctx.sql,
            ctx.user,
            ctx.accessCtx,
            group,
            expect.objectContaining({ includeWatched: true }),
        );
        const summary = parse(res.summaryForModel);
        expect(summary.list).toBe('Harbour Plus');
        expect(summary.items).toEqual([
            { title: 'Glass Orchard', type: 'movie', inLibrary: true },
            { title: 'Lantern Bay', type: 'movie', inLibrary: false, requestable: true },
        ]);
        expect(res.ui).toEqual([
            {
                type: 'cards',
                layout: 'carousel',
                title: 'Harbour Plus',
                items: [card('Glass Orchard', true), card('Lantern Bay', false)],
            },
        ]);
    });

    it('curated_items says so when the list is unknown or has nothing for this user', async () => {
        resolveCuratedGroup.mockResolvedValue(null);
        const unknown = await getListsTool.execute({ kind: 'curated_items', name: 'Nope' }, ctx);
        // The names come along, so the model can retry without another round.
        expect(parse(unknown.summaryForModel)).toMatchObject({
            reason: 'unknown_list',
            lists: ['Harbour Plus'],
        });
        resolveCuratedGroup.mockResolvedValue(group);
        loadCuratedListCards.mockResolvedValue([]);
        const empty = await getListsTool.execute(
            { kind: 'curated_items', name: 'Harbour Plus' },
            ctx,
        );
        expect(parse(empty.summaryForModel)).toMatchObject({ ok: true, items: [] });
        expect(empty.ui).toBeUndefined();
    });

    it('gives an age-restricted profile nothing', async () => {
        const kid = assistantTestCtx({
            user: assistantTestUser({ isAgeRestricted: true, maxAgeRating: 12 }),
        });
        for (const args of [
            { kind: 'curated' as const },
            { kind: 'curated_items' as const, name: 'Harbour Plus' },
        ]) {
            const res = await getListsTool.execute(args, kid);
            expect(parse(res.summaryForModel).ok).toBe(false);
        }
        expect(loadCuratedListCards).not.toHaveBeenCalled();
    });
});

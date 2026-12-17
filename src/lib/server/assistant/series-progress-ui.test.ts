// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import { RecommendedMovieSchema } from '$lib/schemas/assistant-types.js';
import { buildEpisodeCard } from './series-progress-ui.js';

const getEpisodeCardExtras = vi.fn();
vi.mock('../database/queries/assistant-episode-card.queries.js', () => ({
    getEpisodeCardExtras: (...args: unknown[]) => getEpisodeCardExtras(...args),
}));

import { withEpisodeCardExtras } from './episode-card-extras.js';

const EP = '44444444-4444-4444-8444-444444444444';

describe('buildEpisodeCard', () => {
    it('describes the episode: ids, numbers, runtime and resume point', () => {
        const card = buildEpisodeCard('series-1', 'Quillon Harbour', {
            id: EP,
            seasonNumber: 29,
            episodeNumber: 6,
            title: 'City Endings',
            runtimeSeconds: 1320,
            resumeSeconds: 540,
            available: true,
        });
        expect(card.actionUrl).toBe(`/watch/${EP}`);
        expect(card.episode).toEqual({
            id: EP,
            seriesTitle: 'Quillon Harbour',
            seasonNumber: 29,
            episodeNumber: 6,
            title: 'City Endings',
            runtimeSeconds: 1320,
            resumeSeconds: 540,
        });
        expect(RecommendedMovieSchema.safeParse(card).success).toBe(true);
    });

    it('carries no episode when it cannot be played', () => {
        const card = buildEpisodeCard('series-1', 'Quillon Harbour', {
            id: EP,
            seasonNumber: 1,
            episodeNumber: 2,
            title: 'Soon',
            available: false,
        });
        expect(card.episode).toBeUndefined();
        expect(card.actionType).toBe('unavailable');
    });
});

describe('withEpisodeCardExtras', () => {
    const card = buildEpisodeCard('series-1', 'Quillon Harbour', {
        id: EP,
        seasonNumber: 1,
        episodeNumber: 2,
        title: 'Two Lanterns',
        available: true,
    });

    it('adds resume and trickplay width, never overwriting a resume the card has', async () => {
        getEpisodeCardExtras.mockResolvedValueOnce(
            new Map([[EP, { resumeSeconds: 100, trickplayWidth: 320 }]]),
        );
        const [filled] = await withEpisodeCardExtras({} as never, null, [card]);
        expect(filled.episode).toMatchObject({ resumeSeconds: 100, trickplayWidth: 320 });

        getEpisodeCardExtras.mockResolvedValueOnce(
            new Map([[EP, { resumeSeconds: 100, trickplayWidth: 320 }]]),
        );
        const withResume = { ...card, episode: { ...card.episode!, resumeSeconds: 50 } };
        const [kept] = await withEpisodeCardExtras({} as never, null, [withResume]);
        expect(kept.episode?.resumeSeconds).toBe(50);
    });

    it('keeps the cards when the read fails, and skips the read without episodes', async () => {
        getEpisodeCardExtras.mockRejectedValueOnce(new Error('down'));
        expect(await withEpisodeCardExtras({} as never, null, [card])).toEqual([card]);
        getEpisodeCardExtras.mockClear();
        const plain = { ...card, episode: undefined };
        await withEpisodeCardExtras({} as never, null, [plain]);
        expect(getEpisodeCardExtras).not.toHaveBeenCalled();
    });
});

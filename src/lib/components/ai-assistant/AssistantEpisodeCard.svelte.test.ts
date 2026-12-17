// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/** The episode card in an answer. Invented titles. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/stores', () => ({ page: { subscribe: () => () => {} } }));
vi.mock('$env/dynamic/public', () => ({ env: {} }));

import AssistantUiBlocks from './AssistantUiBlocks.svelte';
import type { AssistantUiBlock } from '$lib/schemas/assistant-ui.js';
import type { RecommendedMovie } from '$lib/types/assistant';

const EP = '44444444-4444-4444-8444-444444444444';
const EP2 = '55555555-5555-4555-8555-555555555555';

function episodeCard(over: Record<string, unknown> = {}, id = EP): RecommendedMovie {
    return {
        externalIds: { internal: 'series-1' },
        title: 'Quillon Harbour S29E6: City Endings',
        mediaType: 'series',
        overview: '',
        genres: [],
        isAvailable: true,
        canRequest: false,
        actionUrl: `/watch/${id}`,
        actionType: 'watch',
        episode: {
            id,
            seriesTitle: 'Quillon Harbour',
            seasonNumber: 29,
            episodeNumber: 6,
            title: 'City Endings',
            runtimeSeconds: 1320,
            ...over,
        },
    } as RecommendedMovie;
}

const cards = (...items: RecommendedMovie[]): AssistantUiBlock => ({
    type: 'cards',
    layout: 'list',
    items,
});

const manifest = {
    fileId: '11111111-1111-4111-8111-111111111111',
    width: 320,
    height: 180,
    tileColumns: 10,
    tileRows: 10,
    intervalMs: 10_000,
    thumbnailCount: 132,
    sheets: [
        { index: 0, startMs: 0, endMs: 1_000_000, href: '/api/playback/e/trickplay/320?index=0' },
        {
            index: 1,
            startMs: 1_000_000,
            endMs: 1_320_000,
            href: '/api/playback/e/trickplay/320?index=1',
        },
    ],
};

beforeEach(() => {
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 })),
    );
    // happy-dom does not load images: report every sheet as loaded.
    vi.stubGlobal(
        'Image',
        class {
            onload: (() => void) | null = null;
            set src(_value: string) {
                queueMicrotask(() => this.onload?.());
            }
        },
    );
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('hover: hover') }));
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('episode card', () => {
    it('shows the episode, the time left and a named Continue button', () => {
        render(AssistantUiBlocks, {
            blocks: [cards(episodeCard({ resumeSeconds: 540 }))],
            onplay: vi.fn(),
        });
        const card = screen.getByTestId('assistant-episode-card');
        expect(card.textContent).toContain('S29 E6 · City Endings · 13 min left');
        expect(screen.getByTestId('assistant-episode-open').getAttribute('aria-label')).toBe(
            'Quillon Harbour S29 E6, City Endings, 13 minutes left',
        );
        expect(screen.getByTestId('assistant-episode-play').getAttribute('aria-label')).toBe(
            'Continue Quillon Harbour S29 E6, City Endings, 13 minutes left',
        );
        expect(screen.getByTestId('assistant-episode-progress').getAttribute('aria-hidden')).toBe(
            'true',
        );
        expect(screen.queryByTestId('assistant-tile-rail')).toBeNull();
    });

    it('shows the runtime and no progress when unstarted; Play and open call the host', async () => {
        const onplay = vi.fn();
        const onmovieclick = vi.fn();
        render(AssistantUiBlocks, {
            blocks: [cards(episodeCard())],
            onplay,
            onmovieclick,
        });
        expect(screen.getByTestId('assistant-episode-card').textContent).toContain(
            'S29 E6 · City Endings · 22 min',
        );
        expect(screen.queryByTestId('assistant-episode-progress')).toBeNull();
        await fireEvent.click(screen.getByTestId('assistant-episode-play'));
        expect(onplay.mock.calls[0][0].movie.actionUrl).toBe(`/watch/${EP}`);
        await fireEvent.click(screen.getByTestId('assistant-episode-open'));
        expect(onmovieclick).toHaveBeenCalledTimes(1);
    });

    it('shows the trickplay frame at the resume position, then scrubs and restores', async () => {
        render(AssistantUiBlocks, {
            blocks: [cards(episodeCard({ resumeSeconds: 540, trickplayWidth: 320 }))],
            onplay: vi.fn(),
        });
        // 540 s -> tile 54 -> column 4 of row 5
        await waitFor(() =>
            expect(screen.getByTestId('assistant-episode-frame').style.backgroundPosition).toBe(
                `${(4 / 9) * 100}% ${(5 / 9) * 100}%`,
            ),
        );
        const media = screen.getByTestId('assistant-episode-open');
        media.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
        await fireEvent.pointerEnter(media, { pointerType: 'mouse' });
        // half way over 1320 s = 660 s -> tile 66 -> column 6 of row 6
        await fireEvent.pointerMove(media, { pointerType: 'mouse', clientX: 100 });
        await waitFor(() =>
            expect(screen.getByTestId('assistant-episode-frame').style.backgroundPosition).toBe(
                `${(6 / 9) * 100}% ${(6 / 9) * 100}%`,
            ),
        );
        await fireEvent.pointerLeave(media, { pointerType: 'mouse' });
        await waitFor(() =>
            expect(screen.getByTestId('assistant-episode-frame').style.backgroundPosition).toBe(
                `${(4 / 9) * 100}% ${(5 / 9) * 100}%`,
            ),
        );
    });

    it('does not scrub on touch and keeps the still without trickplay', async () => {
        render(AssistantUiBlocks, {
            blocks: [cards(episodeCard({ trickplayWidth: 320 }))],
        });
        const media = screen.getByTestId('assistant-episode-open');
        await fireEvent.pointerEnter(media, { pointerType: 'touch' });
        await fireEvent.pointerMove(media, { pointerType: 'touch', clientX: 100 });
        expect(screen.queryByTestId('assistant-episode-frame')).toBeNull();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('lists several episodes as compact rows, and posters stay tiles', () => {
        render(AssistantUiBlocks, {
            blocks: [
                cards(episodeCard(), episodeCard({ episodeNumber: 7, title: 'Salt Roads' }, EP2), {
                    ...episodeCard(),
                    actionUrl: '/watch/movie-1',
                    episode: undefined,
                    title: 'Plain Poster',
                } as RecommendedMovie),
            ],
            cardVariant: 'tile',
        });
        expect(screen.getAllByTestId('assistant-episode-row')).toHaveLength(2);
        expect(screen.queryByTestId('assistant-episode-card')).toBeNull();
        expect(screen.getByTestId('assistant-tile-rail')).toBeTruthy();
    });

    it('drops the separate Continue button for an episode the card already plays', () => {
        const blocks: AssistantUiBlock[] = [
            cards(episodeCard({ resumeSeconds: 540 })),
            {
                type: 'client_action',
                action: 'play',
                href: `/watch/${EP}`,
                title: 'Quillon Harbour',
                auto: false,
                continue: { seriesId: 'series-1', code: 'S29 E6' },
            },
        ];
        const { unmount } = render(AssistantUiBlocks, { blocks, onplay: vi.fn() });
        expect(screen.queryByTestId('assistant-continue')).toBeNull();
        unmount();
        render(AssistantUiBlocks, { blocks, showCards: false, onplay: vi.fn() });
        expect(screen.getByTestId('assistant-continue')).toBeTruthy();
    });
});

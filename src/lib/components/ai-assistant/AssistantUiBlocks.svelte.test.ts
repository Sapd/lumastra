// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/** The Continue button and the tile Play button. Invented titles. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/stores', () => ({ page: { subscribe: () => () => {} } }));
vi.mock('$env/dynamic/public', () => ({ env: {} }));

import AssistantUiBlocks from './AssistantUiBlocks.svelte';
import type { AssistantUiBlock } from '$lib/schemas/assistant-ui.js';

const EP = '44444444-4444-4444-8444-444444444444';
const block = (extra: Record<string, unknown> = {}): AssistantUiBlock => ({
    type: 'client_action',
    action: 'play',
    href: `/watch/${EP}`,
    title: 'Quillon Harbour',
    auto: false,
    continue: { seriesId: 'series-1', code: 'S1 E4', episodeTitle: 'Two Lanterns', ...extra },
});

afterEach(cleanup);

describe('Continue button', () => {
    it('names the episode, and hands the episode link to the Play handler', async () => {
        const onplay = vi.fn();
        render(AssistantUiBlocks, { blocks: [block()], onplay });
        const button = screen.getByTestId('assistant-continue');
        expect(button.textContent?.trim()).toBe('▶ Continue S1 E4 · Two Lanterns');
        await fireEvent.click(button);
        expect(onplay).toHaveBeenCalledTimes(1);
        const movie = onplay.mock.calls[0][0].movie;
        expect(movie.externalIds.internal).toBe('series-1');
        expect(movie.actionUrl).toBe(`/watch/${EP}`);
        expect(movie.actionType).toBe('watch');
    });

    it('adds the minutes left when resuming', () => {
        render(AssistantUiBlocks, { blocks: [block({ minutesLeft: 12 })], onplay: vi.fn() });
        expect(screen.getByTestId('assistant-continue').textContent?.trim()).toBe(
            '▶ Continue S1 E4 · Two Lanterns · 12 min left',
        );
    });

    it('is a plain link without a Play handler, and refuses an unsafe href', () => {
        const { unmount } = render(AssistantUiBlocks, { blocks: [block()] });
        expect(screen.getByTestId('assistant-continue').tagName).toBe('A');
        unmount();
        render(AssistantUiBlocks, {
            blocks: [{ ...block(), href: 'https://evil.example' } as AssistantUiBlock],
        });
        expect(screen.queryByTestId('assistant-continue')).toBeNull();
    });
});

describe('card Play button (tile)', () => {
    const movie = (actionType: 'watch' | 'request' | 'unavailable') => ({
        externalIds: { internal: 'm1' },
        title: 'Lamp Keepers',
        mediaType: 'movie' as const,
        overview: '',
        genres: [],
        isAvailable: actionType === 'watch',
        canRequest: false,
        actionUrl: actionType === 'watch' ? '/watch/m1' : '',
        actionType,
    });

    it('shows a Play button on an available card and calls onplay', async () => {
        const onplay = vi.fn();
        render(AssistantUiBlocks, {
            blocks: [{ type: 'cards', layout: 'list', items: [movie('watch')] }],
            cardVariant: 'tile',
            onplay,
        });
        await fireEvent.click(screen.getByTestId('assistant-card-play'));
        expect(onplay).toHaveBeenCalledTimes(1);
    });

    it('shows none on a card that cannot be played', () => {
        render(AssistantUiBlocks, {
            blocks: [{ type: 'cards', layout: 'list', items: [movie('unavailable')] }],
            cardVariant: 'tile',
        });
        expect(screen.queryByTestId('assistant-card-play')).toBeNull();
    });
});

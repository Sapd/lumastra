// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/** The episode level of the drill-in: stills, watched ticks, progress, next up. Titles are invented. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SearchResultItem } from '$lib/api/content';

vi.mock('$env/dynamic/public', () => ({ env: {} }));

import BoxDrillList from './BoxDrillList.svelte';
import type { DrillEpisode } from './box-drill';
import type { BoxDrill } from './box-drill.svelte.js';

afterEach(cleanup);

const still = {
    href: '/api/media/e/images/thumb?v=1',
    variants: { thumb: '/api/media/e/images/thumb?size=thumb&v=1' },
    revision: '1',
    source: 'self',
};

function ep(number: number, extra: Partial<DrillEpisode> = {}): DrillEpisode {
    return {
        id: `e${number}`,
        number,
        seasonNumber: 2,
        title: `The Lantern Keeper ${number}`,
        durationMs: 42 * 60000,
        watched: false,
        playable: true,
        progress: 0,
        item: {
            id: `e${number}`,
            type: 'episode',
            ids: {},
            title: `The Lantern Keeper ${number}`,
            images: number === 1 ? { thumb: still } : {},
        } as unknown as SearchResultItem,
        ...extra,
    };
}

function show(episodes: DrillEpisode[]) {
    const onback = vi.fn();
    const drill = {
        level: 'episodes',
        series: { title: 'Quillon Harbour' },
        season: { number: 2 },
        status: 'ready',
        rows: episodes,
        episodes,
        active: 0,
        announcement: '',
        label: 'Season 2 of Quillon Harbour',
    } as unknown as BoxDrill;
    render(BoxDrillList, {
        drill,
        onback,
        onseason: vi.fn(),
        onopen: vi.fn(),
        onplay: vi.fn(),
        onretry: vi.fn(),
    });
    return { onback };
}

describe('BoxDrillList episodes', () => {
    it('reserves a still slot for every episode and loads the small still of those that have one', () => {
        show([ep(1), ep(2)]);
        const slots = screen.getAllByTestId('home-assistant-poster');
        expect(slots).toHaveLength(2);
        expect(slots[0].querySelector('img')?.getAttribute('src')).toContain('size=thumb');
        expect(slots[1].querySelector('img')).toBeNull();
    });

    it('ticks watched episodes only', () => {
        show([ep(1, { watched: true }), ep(2)]);
        expect(screen.getAllByTestId('home-assistant-drill-watched')).toHaveLength(1);
    });

    it('shows a progress bar and "Continue" on an episode in progress', () => {
        show([ep(1, { watched: true }), ep(2, { progress: 0.4 }), ep(3)]);
        const bar = screen.getByTestId('home-assistant-drill-episode-progress');
        expect(bar.getAttribute('aria-label')).toBe('40% watched');
        expect(screen.getByTestId('home-assistant-drill-continue').textContent).toContain(
            'Continue',
        );
        expect(screen.queryByTestId('home-assistant-drill-next-up')).toBeNull();
    });

    it('marks the first unwatched episode as next up, and nothing when all are watched', () => {
        show([ep(1, { watched: true }), ep(2), ep(3)]);
        const rows = screen.getAllByTestId('home-assistant-drill-episode');
        expect(rows.map((row) => row.getAttribute('data-next-up'))).toEqual([
            'false',
            'true',
            'false',
        ]);
        expect(screen.getByTestId('home-assistant-drill-next-up').textContent).toContain('Next up');
        cleanup();
        show([ep(1, { watched: true })]);
        expect(screen.queryByTestId('home-assistant-drill-next-up')).toBeNull();
    });

    it('goes back one level from the breadcrumb', async () => {
        const { onback } = show([ep(1)]);
        const crumb = screen.getByTestId('home-assistant-drill-back');
        expect(screen.getByTestId('home-assistant-drill-crumb').textContent).toMatch(
            /Quillon Harbour\s*\/\s*Season 2/,
        );
        await fireEvent.click(crumb);
        expect(onback).toHaveBeenCalledOnce();
    });
});

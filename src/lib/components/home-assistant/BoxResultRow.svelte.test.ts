// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/** One rich result row of the homepage box. Example titles are invented. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SearchResultItem } from '$lib/api/content';

vi.mock('$env/dynamic/public', () => ({ env: {} }));

import BoxResultRow from './BoxResultRow.svelte';

afterEach(cleanup);

function row(extra: Record<string, unknown> = {}, type = 'movie'): SearchResultItem {
    return {
        id: 'x1',
        type,
        ids: {},
        title: 'Quillon',
        images: {},
        year: 2021,
        availability: { isAvailable: true, hasFile: true },
        ...extra,
    } as SearchResultItem;
}

function show(item: SearchResultItem) {
    const onopen = vi.fn();
    const onplay = vi.fn();
    render(
        // The row is a list item: give it its list.
        BoxResultRow,
        { item, query: 'qui', id: 'opt-0', onopen, onplay },
    );
    return { onopen, onplay };
}

describe('BoxResultRow', () => {
    it('shows the type, the year and the availability next to the title', () => {
        show(row());
        const li = screen.getByRole('option');
        expect(li.textContent).toContain('Quillon');
        expect(li.textContent).toContain('2021');
        expect(li.textContent).toContain('Movies');
        expect(li.textContent).toContain('Available');
        expect(li.querySelector('svg')).not.toBeNull();
    });

    it('names the episode and its series: "S2 E8 · Series title"', () => {
        show(
            row(
                {
                    title: 'The Lighthouse Bet',
                    context: {
                        seasonNumber: 2,
                        episodeNumber: 8,
                        series: { id: 's', title: 'Long Harbour' },
                    },
                },
                'episode',
            ),
        );
        expect(screen.getByRole('option').textContent).toContain('S2 E8 · Long Harbour');
    });

    it('Play starts the title without opening the details; the row opens them', async () => {
        const item = row();
        const { onopen, onplay } = show(item);
        await fireEvent.click(screen.getByTestId('home-assistant-result-play'));
        expect(onplay).toHaveBeenCalledWith(item);
        expect(onopen).not.toHaveBeenCalled();
        await fireEvent.click(screen.getByRole('option'));
        expect(onopen).toHaveBeenCalledWith(item);
    });

    it('offers no Play for a series or a title the library lacks', () => {
        show(row({}, 'series'));
        expect(screen.queryByTestId('home-assistant-result-play')).toBeNull();
        cleanup();
        show(row({ availability: { isAvailable: false, canRequest: true } }));
        expect(screen.queryByTestId('home-assistant-result-play')).toBeNull();
        expect(screen.getByRole('option').textContent).toContain('Not available');
    });
});

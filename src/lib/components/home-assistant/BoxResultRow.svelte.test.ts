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
    it('names Ctrl/⌘+Enter as the playing shortcut on a playable option', () => {
        show(row());
        expect(screen.getByRole('option').getAttribute('aria-keyshortcuts')).toBe(
            'Control+Enter Meta+Enter',
        );
    });

    it('names no shortcut on an option that cannot be played', () => {
        show(row({}, 'artist'));
        expect(screen.getByRole('option').getAttribute('aria-keyshortcuts')).toBeNull();
    });

    it('shows the type, the year and the availability next to the title', () => {
        show(row());
        const li = screen.getByRole('option');
        expect(li.textContent).toContain('Quillon');
        expect(li.textContent).toContain('2021');
        expect(li.textContent).toContain('Movie');
        expect(li.textContent).not.toContain('Movies');
        expect(li.textContent).toContain('Available');
        expect(li.querySelector('svg')).not.toBeNull();
    });

    it('shows the singular type and the episode number: "Episode · S1 E7"', () => {
        show(
            row(
                {
                    title: 'The Lighthouse Bet',
                    context: {
                        seasonNumber: 1,
                        episodeNumber: 7,
                        series: { id: 's', title: 'Long Harbour' },
                    },
                },
                'episode',
            ),
        );
        const text = screen.getByRole('option').textContent ?? '';
        expect(text).toContain('Episode');
        expect(text).not.toContain('Episodes');
        expect(text).toContain('S1 E7');
        expect(text).toContain('Long Harbour');
    });

    it('uses the singular type for a series', () => {
        show(row({ title: 'Long Harbour' }, 'series'));
        const text = screen.getByRole('option').textContent ?? '';
        expect(text).toContain('Series');
        expect(text).not.toContain('Movie');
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

describe('BoxResultRow drill button', () => {
    function showWithDrill(item: SearchResultItem) {
        const onopen = vi.fn();
        const ondrill = vi.fn();
        render(BoxResultRow, { item, query: 'qui', id: 'opt-0', onopen, onplay: vi.fn(), ondrill });
        return { onopen, ondrill };
    }

    it('makes the chevron of a series a button that drills without opening the row', async () => {
        const { onopen, ondrill } = showWithDrill(row({}, 'series'));
        const button = screen.getByTestId('home-assistant-result-drill');
        expect(button.tagName).toBe('BUTTON');
        expect(button.getAttribute('aria-label')).toBe('Browse seasons');
        await fireEvent.click(button);
        expect(ondrill).toHaveBeenCalledOnce();
        expect(onopen).not.toHaveBeenCalled();
    });

    it('keeps a plain chevron on other kinds, on a series the library lacks, and without a handler', () => {
        showWithDrill(row({}, 'movie'));
        expect(screen.queryByTestId('home-assistant-result-drill')).toBeNull();
        cleanup();
        showWithDrill(row({ availability: { isAvailable: false } }, 'series'));
        expect(screen.queryByTestId('home-assistant-result-drill')).toBeNull();
        cleanup();
        show(row({}, 'series'));
        expect(screen.queryByTestId('home-assistant-result-drill')).toBeNull();
    });
});

describe('BoxResultRow poster slot', () => {
    const descriptor = {
        href: '/api/media/p1/images/poster?v=1',
        variants: { thumb: '/api/media/p1/images/poster?size=thumb&v=1' },
        revision: '1',
        source: 'self',
        placeholder: { color: '#336699' },
    };

    it('reserves the slot with a placeholder before any picture is there', () => {
        show(row({ images: {} }, 'artist'));
        const slot = screen.getByTestId('home-assistant-poster');
        expect(slot.querySelector('svg')).not.toBeNull();
        expect(slot.querySelector('img')).toBeNull();
    });

    it('asks for the small thumbnail and fades it in only once it has loaded', async () => {
        show(row({ images: { poster: descriptor } }));
        const slot = screen.getByTestId('home-assistant-poster');
        const img = slot.querySelector('img') as HTMLImageElement;
        expect(img.getAttribute('src')).toContain('size=thumb');
        expect(img.classList.contains('shown')).toBe(false);
        await fireEvent.load(img);
        expect(img.classList.contains('shown')).toBe(true);
    });

    it('uses the dominant colour the API gave as the placeholder', () => {
        show(row({ images: { poster: descriptor } }));
        expect(screen.getByTestId('home-assistant-poster').style.backgroundColor).not.toBe('');
    });

    it('keeps the placeholder when the picture fails to load', async () => {
        show(row({ images: { poster: descriptor } }));
        const slot = screen.getByTestId('home-assistant-poster');
        await fireEvent.error(slot.querySelector('img') as HTMLImageElement);
        expect(slot.querySelector('img')).toBeNull();
        expect(slot.querySelector('svg')).not.toBeNull();
    });

    it('lets an episode without a poster borrow its series art', () => {
        show(
            row(
                {
                    images: {},
                    context: {
                        series: {
                            id: 's1',
                            catalogId: 'b3c1c0de-0000-4000-8000-000000000001',
                            title: 'Long Harbour',
                        },
                    },
                },
                'episode',
            ),
        );
        const img = screen.getByTestId('home-assistant-poster').querySelector('img');
        expect(img?.getAttribute('src')).toContain('b3c1c0de-0000-4000-8000-000000000001');
        expect(img?.getAttribute('src')).toContain('size=thumb');
    });
});

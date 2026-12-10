// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

/**
 * "New episodes available" card copy: the reason line is plural-aware
 * ("you've watched 1 episode", not "1 episodes") and "+N more" counts only
 * the OTHER new episodes of the series.
 */

import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';
import NewEpisodeBanner from './NewEpisodeBanner.svelte';
import type { NewEpisodeAlert } from '$lib/schemas/api-for-you-responses';

const SERIES_ID = '11111111-1111-4111-8111-111111111111';
const EPISODE_ID = '22222222-2222-4222-8222-222222222222';

function alert(
    count: number,
    watchedEpisodeCount: number,
    followReason: 'watched' | 'followed' | 'watchlist' = 'watched',
): NewEpisodeAlert {
    return {
        id: EPISODE_ID,
        catalogId: EPISODE_ID,
        type: 'episode',
        ids: {},
        title: 'The Lighthouse Keeper',
        images: {},
        availability: { isAvailable: true, hasFile: true, canRequest: false },
        context: {
            series: { id: SERIES_ID, catalogId: SERIES_ID, title: 'Harbour Lights' },
            seasonNumber: 3,
            episodeNumber: 4,
            airDate: new Date().toISOString(),
        },
        reason: { kind: 'new_release', label: 'S3E4' },
        newEpisodes: { count, watchedEpisodeCount, followReason },
    };
}

afterEach(() => cleanup());

describe('NewEpisodeBanner copy', () => {
    test('one watched episode reads "1 episode watched"', () => {
        const { container } = render(NewEpisodeBanner, { props: { alerts: [alert(1, 1)] } });
        expect(container.textContent).toContain("you've watched 1 episode");
        expect(container.textContent).not.toContain('1 episodes');
    });

    test('several watched episodes use the plural', () => {
        const { container } = render(NewEpisodeBanner, { props: { alerts: [alert(1, 3)] } });
        expect(container.textContent).toContain("you've watched 3 episodes");
    });

    test('"+N more" counts the other new episodes and is absent for a single one', () => {
        const single = render(NewEpisodeBanner, { props: { alerts: [alert(1, 3)] } });
        expect(single.container.textContent).not.toMatch(/\+\d+ more/);
        cleanup();
        const many = render(NewEpisodeBanner, { props: { alerts: [alert(3, 3)] } });
        expect(many.container.textContent).toContain('+2 more');
    });

    test('every card carries the NEW badge, never REQUESTED', () => {
        const { container } = render(NewEpisodeBanner, { props: { alerts: [alert(2, 5)] } });
        expect(container.textContent).toContain('NEW');
        expect(container.textContent).not.toContain('REQUESTED');
    });
});

describe('NewEpisodeBanner card menu', () => {
    function menuButton(): HTMLElement {
        return screen.getByRole('button', { name: /Harbour Lights, options/ });
    }

    test('the menu button is visible without hover (no opacity-0 on it or its ancestors)', () => {
        const { container } = render(NewEpisodeBanner, { props: { alerts: [alert(1, 3)] } });
        let el: HTMLElement | null = menuButton();
        while (el && el !== container) {
            expect(el.className).not.toMatch(/opacity-0/);
            el = el.parentElement;
        }
    });

    test('"Hide for now" calls ondismiss with the series', async () => {
        const ondismiss = vi.fn();
        const onopenSeries = vi.fn();
        render(NewEpisodeBanner, { props: { alerts: [alert(1, 3)], ondismiss, onopenSeries } });
        await fireEvent.click(menuButton());
        await fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide for now' }));
        expect(ondismiss).toHaveBeenCalledWith({
            seriesName: 'Harbour Lights',
            seriesInternalId: SERIES_ID,
        });
        expect(onopenSeries).not.toHaveBeenCalled();
    });

    test('"Not interested in this series" calls onexclude with the series', async () => {
        const onexclude = vi.fn();
        render(NewEpisodeBanner, { props: { alerts: [alert(1, 3)], onexclude } });
        await fireEvent.click(menuButton());
        await fireEvent.click(
            await screen.findByRole('menuitem', { name: 'Not interested in this series' }),
        );
        expect(onexclude).toHaveBeenCalledWith({
            seriesName: 'Harbour Lights',
            seriesInternalId: SERIES_ID,
        });
    });

    test('opening the menu does not open the series', async () => {
        const onopenSeries = vi.fn();
        render(NewEpisodeBanner, { props: { alerts: [alert(1, 3)], onopenSeries } });
        await fireEvent.click(menuButton());
        expect(onopenSeries).not.toHaveBeenCalled();
    });

    test('reason line: watched count (plural-aware), watchlist, followed', () => {
        const watched = render(NewEpisodeBanner, { props: { alerts: [alert(1, 1)] } });
        expect(watched.container.textContent).toContain("Following · you've watched 1 episode");
        expect(watched.container.textContent).not.toContain('1 episodes');
        cleanup();
        const many = render(NewEpisodeBanner, { props: { alerts: [alert(1, 87)] } });
        expect(many.container.textContent).toContain("Following · you've watched 87 episodes");
        cleanup();
        const list = render(NewEpisodeBanner, { props: { alerts: [alert(1, 1, 'watchlist')] } });
        expect(list.container.textContent).toContain('Following · on your watchlist');
        cleanup();
        const followed = render(NewEpisodeBanner, { props: { alerts: [alert(1, 1, 'followed')] } });
        expect(followed.container.textContent).toContain('Following');
        expect(followed.container.textContent).not.toContain("you've watched");
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as m from '$lib/paraglide/messages';
import type { UniversalMediaItem } from '$lib/schemas/api-responses';
import UniversalMediaCard from './UniversalMediaCard.svelte';

const env = vi.hoisted(() => ({ PUBLIC_REQUESTURL: '/requests' }));
vi.mock('$env/dynamic/public', () => ({ env }));
vi.mock('$lib/utils/modal-utils', () => ({ openArtistModal: vi.fn() }));
vi.mock('$lib/utils/similar-prefetch', () => ({ prefetchSimilar: vi.fn() }));

function requestItem(overrides: Partial<UniversalMediaItem> = {}): UniversalMediaItem {
    return {
        id: 'search-603',
        externalIds: { tmdb: '603' },
        mediaType: 'anfragen' as UniversalMediaItem['mediaType'],
        title: 'A requested film',
        image: '/poster.png',
        isAvailable: false,
        hasFiles: false,
        canRequest: false,
        clickData: { mediaType: 'anfragen', requestMediaType: 'movie' },
        ...overrides,
    };
}

const pill = () => screen.queryByTestId('request-status-pill');

beforeEach(() => {
    env.PUBLIC_REQUESTURL = '/requests';
    window.matchMedia = vi.fn().mockImplementation(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }));
});
afterEach(cleanup);

describe('card open-request status pill', () => {
    it.each([
        ['pending', () => m.requested()],
        ['processing', () => m.status_in_progress()],
    ] as const)(
        'shows the %s state in the list layout used by the search overlay',
        (status, label) => {
            render(UniversalMediaCard, {
                item: requestItem({
                    clickData: { mediaType: 'anfragen', requestStatus: status },
                }),
                variant: 'list',
            });
            expect(pill()?.textContent?.trim()).toBe(label());
        },
    );

    it('shows no state in the list layout without an open request', () => {
        render(UniversalMediaCard, { item: requestItem(), variant: 'list' });
        expect(pill()).toBeNull();
    });

    it('shows "Requested" for a pending request', () => {
        render(UniversalMediaCard, {
            item: requestItem({
                clickData: { mediaType: 'anfragen', requestStatus: 'pending' },
            }),
        });
        expect(pill()?.textContent?.trim()).toBe(m.requested());
    });

    it('shows "In progress" for a processing request', () => {
        render(UniversalMediaCard, {
            item: requestItem({
                clickData: { mediaType: 'anfragen', requestStatus: 'processing' },
            }),
        });
        expect(pill()?.textContent?.trim()).toBe(m.status_in_progress());
    });

    it('shows nothing without a request status', () => {
        render(UniversalMediaCard, { item: requestItem() });
        expect(pill()).toBeNull();
    });

    it('shows nothing on a non-request card even with a status in its click data', () => {
        render(UniversalMediaCard, {
            item: requestItem({
                mediaType: 'movie',
                clickData: { mediaType: 'movie', requestStatus: 'pending' },
            }),
        });
        expect(pill()).toBeNull();
    });

    it('stays visible next to a similarity or rank badge', () => {
        const clickData = { mediaType: 'anfragen', requestStatus: 'pending' };
        render(UniversalMediaCard, { item: requestItem({ clickData, similarityScore: 0.9 }) });
        expect(pill()).not.toBeNull();
        cleanup();
        render(UniversalMediaCard, { item: requestItem({ clickData, rank: 3 }) });
        expect(pill()).not.toBeNull();
    });

    it('stays visible on hover', async () => {
        const { container } = render(UniversalMediaCard, {
            item: requestItem({
                clickData: { mediaType: 'anfragen', requestStatus: 'processing' },
            }),
        });
        await fireEvent.mouseEnter(container.firstElementChild as Element);
        expect(pill()).not.toBeNull();
    });
});

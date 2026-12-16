// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * An admin can now save the Seerr URL in settings, so the browser may have no
 * PUBLIC_REQUESTURL in its env at all: the Request action must follow the
 * `requestUrl` the root layout serves.
 */

import { cleanup, render, screen } from '@testing-library/svelte';
import { readable } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as m from '$lib/paraglide/messages';
import type { UniversalMediaItem } from '$lib/schemas/api-responses';

const pageData = vi.hoisted(() => ({ requestUrl: '' as string | undefined }));
vi.mock('$app/stores', () => ({
    get page() {
        return readable({
            data: { features: {}, user: {}, requestUrl: pageData.requestUrl },
            url: new URL('http://localhost/'),
        });
    },
}));
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$lib/utils/modal-utils', () => ({ openArtistModal: vi.fn() }));
vi.mock('$lib/utils/similar-prefetch', () => ({ prefetchSimilar: vi.fn() }));

import UniversalMediaCard from './UniversalMediaCard.svelte';

const movie: UniversalMediaItem = {
    id: 'search-10000000-0000-0000-0000-000000000001',
    externalIds: { internal: '10000000-0000-0000-0000-000000000001' },
    mediaType: 'movie',
    title: 'A catalog movie',
    image: '/poster.png',
    isAvailable: false,
    hasFiles: false,
    canRequest: true,
};

beforeEach(() => {
    window.matchMedia = vi.fn().mockImplementation(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }));
});
afterEach(cleanup);

describe('Request action follows the layout request URL', () => {
    it('shows Request when the env is empty but the page data has requestUrl', () => {
        pageData.requestUrl = 'https://seerr.admin-set.test';
        render(UniversalMediaCard, { item: movie, variant: 'list' });
        expect(screen.getByRole('button', { name: new RegExp(m.request()) })).toBeTruthy();
    });

    it('hides Request when neither the env nor the page data has a URL', () => {
        pageData.requestUrl = '';
        render(UniversalMediaCard, { item: movie, variant: 'list' });
        expect(screen.queryByRole('button', { name: new RegExp(m.request()) })).toBeNull();
    });
});

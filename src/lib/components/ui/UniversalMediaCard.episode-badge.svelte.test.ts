// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UniversalMediaItem } from '$lib/schemas/api-responses';
import UniversalMediaCard from './UniversalMediaCard.svelte';
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$lib/utils/modal-utils', () => ({ openArtistModal: vi.fn() }));

const episode: UniversalMediaItem = {
    id: '10000000-0000-0000-0000-000000000009',
    mediaType: 'episode',
    title: 'Lantern Bay',
    subtitle: 'S3:E9 - The Long Night',
    image: '/test-thumb.png',
    externalIds: {},
    isAvailable: true,
    canRequest: false,
    seasonNumber: 3,
    episodeNumber: 9,
};

beforeEach(() => {
    window.matchMedia = vi.fn().mockImplementation(
        () =>
            ({
                matches: false,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            }) as unknown as MediaQueryList,
    );
});
afterEach(cleanup);

/** Count text nodes that read exactly "S3:E9" (the image badge). */
function badgeCount(container: HTMLElement): number {
    return [...container.querySelectorAll('span.badge')].filter(
        (el) => el.textContent?.trim() === 'S3:E9',
    ).length;
}

describe('episode S:E badge on backdrop cards (Jump back in)', () => {
    it('is left out when the subtitle already names the episode', () => {
        const { container } = render(UniversalMediaCard, { item: episode, variant: 'backdrop' });
        expect(badgeCount(container)).toBe(0);
        expect(container.textContent).toContain('S3:E9 - The Long Night');
    });

    it('stays when the subtitle does not name the episode', () => {
        const { container } = render(UniversalMediaCard, {
            item: { ...episode, subtitle: 'The Long Night' },
            variant: 'backdrop',
        });
        expect(badgeCount(container)).toBe(1);
    });

    it('stays on poster cards, which show no episode subtitle', () => {
        const { container } = render(UniversalMediaCard, { item: episode });
        expect(badgeCount(container)).toBe(1);
    });
});

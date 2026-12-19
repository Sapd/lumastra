// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import type { SearchResultItem } from '$lib/api/content';

vi.mock('$env/dynamic/public', () => ({ env: {} }));

import { episodeStill, resultPoster, safeColor } from './box-result-poster';

const item = (extra: Record<string, unknown>, type = 'movie') =>
    ({ id: 'x', type, ids: {}, title: 'Quillon', images: {}, ...extra }) as SearchResultItem;

const desc = (name: string, color?: string) => ({
    href: `/api/media/a/images/${name}`,
    variants: { thumb: `/api/media/a/images/${name}?size=thumb` },
    revision: '1',
    source: 'self' as const,
    ...(color ? { placeholder: { color } } : {}),
});

describe('resultPoster', () => {
    it('prefers the poster at the thumb size and carries its dominant colour', () => {
        const poster = resultPoster(item({ images: { poster: desc('poster', '#112233') } }));
        expect(poster.src).toContain('size=thumb');
        expect(poster.color).toBe('#112233');
    });

    it('falls back to the series poster of an episode, then to nothing', () => {
        const withSeries = item(
            {
                context: {
                    series: {
                        id: 's',
                        catalogId: 'c0ffee00-0000-4000-8000-000000000002',
                        title: 'Long Harbour',
                    },
                },
            },
            'episode',
        );
        expect(resultPoster(withSeries).src).toContain('c0ffee00-0000-4000-8000-000000000002');
        expect(resultPoster(item({}, 'episode')).src).toBe('');
    });

    it('asks the catalog for a series without images, but not for a track', () => {
        expect(
            resultPoster(item({ catalogId: 'c0ffee00-0000-4000-8000-000000000003' }, 'series')).src,
        ).toContain('c0ffee00-0000-4000-8000-000000000003');
        expect(
            resultPoster(item({ catalogId: 'c0ffee00-0000-4000-8000-000000000003' }, 'track')).src,
        ).toBe('');
    });
});

describe('safeColor / episodeStill', () => {
    it('only lets plain hex colours into a style', () => {
        expect(safeColor('#aabbcc')).toBe('#aabbcc');
        expect(safeColor('red; background:url(x)')).toBeUndefined();
        expect(safeColor(undefined)).toBeUndefined();
    });

    it('takes the landscape still of an episode', () => {
        expect(episodeStill(item({ images: { thumb: desc('thumb') } }, 'episode')).src).toContain(
            'size=thumb',
        );
        expect(episodeStill(item({}, 'episode')).src).toBe('');
    });
});

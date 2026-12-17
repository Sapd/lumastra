// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { TrickplayManifestResponse } from '$lib/schemas/playback-trickplay';
import { cssUrl, frameForTime, timeForRatio } from './episode-trickplay';

const manifest: TrickplayManifestResponse = {
    fileId: '11111111-1111-4111-8111-111111111111',
    width: 320,
    height: 180,
    tileColumns: 10,
    tileRows: 10,
    intervalMs: 10_000,
    thumbnailCount: 130,
    sheets: [
        { index: 0, startMs: 0, endMs: 1_000_000, href: '/api/playback/e/trickplay/320?index=0' },
        {
            index: 1,
            startMs: 1_000_000,
            endMs: 1_300_000,
            href: '/api/playback/e/trickplay/320?index=1',
        },
    ],
};

describe('frameForTime', () => {
    it('picks the tile of the interval, in the first sheet', () => {
        // 95 s -> tile 9 -> column 9 of row 0
        const frame = frameForTime(manifest, 95);
        expect(frame).toEqual({
            href: '/api/playback/e/trickplay/320?index=0',
            backgroundSize: '1000% 1000%',
            backgroundPosition: '100% 0%',
        });
    });

    it('moves to the next sheet after cols x rows tiles, and sizes the short last sheet', () => {
        // 1050 s -> tile 105 -> sheet 1, cell 5 -> col 5 row 0; 30 tiles = 3 rows
        const frame = frameForTime(manifest, 1050);
        expect(frame?.href).toBe('/api/playback/e/trickplay/320?index=1');
        expect(frame?.backgroundSize).toBe('1000% 300%');
        expect(frame?.backgroundPosition).toBe(`${(5 / 9) * 100}% 0%`);
    });

    it('clamps to the last tile and to zero', () => {
        expect(frameForTime(manifest, 99_999)?.backgroundPosition).toBe(`${(9 / 9) * 100}% 100%`);
        expect(frameForTime(manifest, -5)?.backgroundPosition).toBe('0% 0%');
    });

    it('is null without tiles, a missing sheet or an off-site href', () => {
        expect(frameForTime({ ...manifest, thumbnailCount: 0 }, 5)).toBeNull();
        expect(frameForTime({ ...manifest, sheets: [] }, 5)).toBeNull();
        expect(
            frameForTime(
                { ...manifest, sheets: [{ ...manifest.sheets[0], href: '//evil.example/x' }] },
                5,
            ),
        ).toBeNull();
    });
});

describe('timeForRatio and cssUrl', () => {
    it('maps the pointer position over the duration', () => {
        expect(timeForRatio(0.5, 2700)).toBe(1350);
        expect(timeForRatio(-1, 2700)).toBe(0);
        expect(timeForRatio(4, 2700)).toBe(2700);
    });
    it('keeps quotes out of the url', () => {
        expect(cssUrl('/a"b')).toBe('url("/a%22b")');
    });
});

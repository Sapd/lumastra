// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The seek-preview frame of an episode card. It uses the routes and the tile
 * math of the player's scrub preview (`ProgressBar.svelte`):
 *
 * - manifest: `GET /api/playback/<episodeId>/trickplay/<width>/manifest`
 *   (`TrickplayManifestResponse`: tile grid, interval, one href per sprite sheet)
 * - tile of a time `t`: `tileIndex = floor(t / (intervalMs / 1000))`, sheet
 *   `floor(tileIndex / (cols * rows))`, cell `tileIndex % (cols * rows)` at
 *   column `cell % cols`, row `floor(cell / cols)`.
 *
 * Unlike the player, which sets pixel offsets, the card scales (its box is
 * fluid), so the frame is placed with percentages of the sprite sheet.
 *
 * @module components/ai-assistant/episode-trickplay
 */

import { resolve } from '$lib/paths';
import {
    TrickplayManifestResponseSchema,
    type TrickplayManifestResponse,
} from '$lib/schemas/playback-trickplay';

export interface TrickplayFrame {
    /** Sprite sheet href from the manifest. */
    href: string;
    /** CSS `background-size` and `background-position` placing the tile in the box. */
    backgroundSize: string;
    backgroundPosition: string;
}

/** The sprite sheet and tile that show second `seconds` of the episode, or null. */
export function frameForTime(
    manifest: TrickplayManifestResponse,
    seconds: number,
): TrickplayFrame | null {
    if (manifest.thumbnailCount <= 0) return null;
    const perSheet = manifest.tileColumns * manifest.tileRows;
    const interval = manifest.intervalMs / 1000;
    const tileIndex = Math.min(
        manifest.thumbnailCount - 1,
        Math.max(0, Math.floor(Math.max(0, seconds) / interval)),
    );
    const sheetIndex = Math.floor(tileIndex / perSheet);
    const sheet = manifest.sheets.find((candidate) => candidate.index === sheetIndex);
    if (!sheet || !sheet.href.startsWith('/') || sheet.href.startsWith('//')) return null;
    const cell = tileIndex % perSheet;
    const col = cell % manifest.tileColumns;
    const row = Math.floor(cell / manifest.tileColumns);
    // The last sheet holds fewer rows and is exactly as tall as it needs to be.
    const tilesInSheet = Math.min(perSheet, manifest.thumbnailCount - sheetIndex * perSheet);
    const rowsInSheet = Math.max(1, Math.ceil(tilesInSheet / manifest.tileColumns));
    const x = manifest.tileColumns > 1 ? (col / (manifest.tileColumns - 1)) * 100 : 0;
    const y = rowsInSheet > 1 ? (row / (rowsInSheet - 1)) * 100 : 0;
    return {
        href: sheet.href,
        backgroundSize: `${manifest.tileColumns * 100}% ${rowsInSheet * 100}%`,
        backgroundPosition: `${x}% ${y}%`,
    };
}

/** Seconds into the episode for a pointer at `ratio` (0..1) across the card. */
export function timeForRatio(ratio: number, durationSeconds: number): number {
    return Math.min(1, Math.max(0, ratio)) * durationSeconds;
}

const manifests = new Map<string, Promise<TrickplayManifestResponse | null>>();
const sheets = new Map<string, Promise<boolean>>();

/** The manifest of an episode at one width; null when it has none. Cached per page. */
export function loadManifest(
    episodeId: string,
    width: number,
): Promise<TrickplayManifestResponse | null> {
    const key = `${episodeId}:${width}`;
    let pending = manifests.get(key);
    if (!pending) {
        pending = (async () => {
            try {
                const response = await fetch(
                    resolve(
                        `/api/playback/${encodeURIComponent(episodeId)}/trickplay/${width}/manifest`,
                    ),
                );
                if (!response.ok) return null;
                return TrickplayManifestResponseSchema.parse(await response.json());
            } catch {
                return null;
            }
        })();
        manifests.set(key, pending);
    }
    return pending;
}

/** Loads a sprite sheet into the browser cache; true when it is usable. */
export function preloadSheet(href: string): Promise<boolean> {
    let pending = sheets.get(href);
    if (!pending) {
        pending = new Promise<boolean>((done) => {
            const image = new Image();
            image.onload = () => done(true);
            image.onerror = () => done(false);
            image.src = href;
        });
        sheets.set(href, pending);
    }
    return pending;
}

/** A CSS `url()` that cannot break out of its quotes. */
export function cssUrl(href: string): string {
    return `url("${href.replace(/["\\\n\r]/g, (c) => encodeURIComponent(c))}")`;
}

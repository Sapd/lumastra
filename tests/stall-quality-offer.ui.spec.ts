// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Repeated stalls in Original quality offer a lower quality, and taking it
 * restarts the stream capped for this session without saving the choice.
 *
 * The seeded fixture is 320x240 at ~57 kbit/s, below every rung of the ladder,
 * so the probe response is patched to the prod file that motivated the offer
 * (1920x800 at 6.66 Mbit/s, 2026-12-13). Stalls are real `waiting` events on
 * the real <video>, handled by the real controller; no player internals are
 * reached into.
 */

import type { Page, Request, Route } from '@playwright/test';
import { adminTest as test, expect } from './fixtures/auth';
import { TEST_MEDIA_ITEM_ID } from './global-setup';

// Page load, the 3 s post-seek grace, stalls that must last over 1 s and the
// 2 s preference-sync debounce do not fit the default 30 s.
test.describe.configure({ timeout: 60_000 });

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Rewrite every video-track-shaped object to the prod file's size and bitrate. */
function patchVideoTracks(node: Json): void {
    if (Array.isArray(node)) {
        node.forEach(patchVideoTracks);
        return;
    }
    if (node === null || typeof node !== 'object') return;
    if (typeof node.width === 'number' && typeof node.height === 'number' && 'codec' in node) {
        node.width = 1920;
        node.height = 800;
        node.bitrate = 6_663_000;
    }
    Object.values(node).forEach(patchVideoTracks);
}

/**
 * The player takes the tracks from the play-session start when it has one and
 * from the probe otherwise, so both responses carry the prod file's numbers.
 */
async function patchSourceSize(page: Page): Promise<void> {
    const patch = async (route: Route): Promise<void> => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        const body = (await response.json()) as Json;
        patchVideoTracks(body);
        await route.fulfill({ response, json: body });
    };
    await page.route('**/api/media/*/playability', patch);
    await page.route('**/api/play-sessions', patch);
}

async function stall(page: Page): Promise<void> {
    await page.locator('video').evaluate((video: HTMLVideoElement) => {
        video.dispatchEvent(new Event('waiting'));
    });
}

/**
 * The player seeks to the start position while loading, and a stall within
 * SEEK.GRACE_PERIOD_MS (3 s) of a seek is not counted. Wait past it.
 */
async function waitPastSeekGrace(page: Page): Promise<void> {
    await page.waitForTimeout(3500);
}

/** `play` initializes the player (bootstrapFirstPlay); `playing` ends a stall. */
async function resume(page: Page): Promise<void> {
    await page.locator('video').evaluate((video: HTMLVideoElement) => {
        video.dispatchEvent(new Event('play'));
        video.dispatchEvent(new Event('playing'));
    });
}

/** A stall counts only once it has lasted MIN_STALL_MS (1 s). */
async function stallFor(page: Page, ms: number): Promise<void> {
    await stall(page);
    await page.waitForTimeout(ms);
    await resume(page);
}

test('repeated stalls offer a lower quality that applies for this session only', async ({
    page,
}) => {
    await page.addInitScript(() => {
        HTMLMediaElement.prototype.play = async function (): Promise<void> {};
    });
    await patchSourceSize(page);

    await page.goto(`/watch/${TEST_MEDIA_ITEM_ID}`);
    await expect
        .poll(
            () =>
                page
                    .locator('video')
                    .evaluate(
                        (video: HTMLVideoElement) =>
                            video.currentSrc.length > 0 &&
                            video.readyState >= HTMLMediaElement.HAVE_METADATA,
                    )
                    .catch(() => false),
            { timeout: 20000 },
        )
        .toBe(true);

    // Watched from the start: no path may save the session-only choice.
    const preferenceWrites: Request[] = [];
    page.on('request', (r) => {
        if (r.url().includes('/api/me/playback-preferences') && r.method() !== 'GET') {
            preferenceWrites.push(r);
        }
    });

    const offer = page.getByTestId('stall-quality-offer');

    // Playback starts; a short hiccup and then one stall are not enough.
    await resume(page);
    await waitPastSeekGrace(page);
    await stallFor(page, 300);
    await stallFor(page, 1500);
    await expect(offer).toHaveCount(0);

    // The second genuine stall inside the window brings up the offer.
    await stall(page);
    await expect(offer).toBeVisible();
    const accept = page.getByTestId('stall-quality-accept');
    await expect(accept).toContainText('720p - 4 Mbps');

    const restart = page.waitForRequest(
        (r) =>
            r.method() === 'POST' &&
            /\/api\/(v1\/)?play-sessions$/.test(new URL(r.url()).pathname) &&
            (r.postData() ?? '').includes('maxVideoBitrateBps'),
        { timeout: 20000 },
    );
    await accept.click();
    const startRequest = await restart;
    const caps = (startRequest.postDataJSON() as { capabilities?: Record<string, unknown> })
        .capabilities;
    expect(caps?.maxVideoBitrateBps).toBe(4_000_000);
    expect(caps?.maxHeight).toBe(720);
    await expect(offer).toHaveCount(0);

    // Preference writes flush 2 s after a change (preferences-sync.svelte.ts);
    // wait past that before asserting none was sent.
    await page.waitForTimeout(3000);
    expect(preferenceWrites).toHaveLength(0);
});

test('dismissing keeps Original and does not ask again', async ({ page }) => {
    await page.addInitScript(() => {
        HTMLMediaElement.prototype.play = async function (): Promise<void> {};
    });
    await patchSourceSize(page);
    await page.goto(`/watch/${TEST_MEDIA_ITEM_ID}`);
    await expect
        .poll(
            () =>
                page
                    .locator('video')
                    .evaluate((video: HTMLVideoElement) => video.currentSrc.length > 0)
                    .catch(() => false),
            { timeout: 20000 },
        )
        .toBe(true);

    const offer = page.getByTestId('stall-quality-offer');
    await resume(page);
    await waitPastSeekGrace(page);
    await stallFor(page, 1500);
    await stall(page);
    await expect(offer).toBeVisible();
    await page.getByTestId('stall-quality-dismiss').click();
    await expect(offer).toHaveCount(0);

    await resume(page);
    await stallFor(page, 1500);
    await stallFor(page, 1500);
    await expect(offer).toHaveCount(0);
});

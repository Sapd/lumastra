// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Series follow preferences (Following / Not interested), end to end.
 *
 * Design: docs/superpowers/specs/2026-12-10-series-follow-preferences-design.md (repo root).
 *
 * The test user watched two episodes of a series on different days (so it is
 * auto-followed), a third episode arrived two days ago, and one unread
 * `library.new_episode` notification exists. Rows are seeded with fresh ids and
 * removed again, using DATABASE_URL like resume-handoff.ui.spec.ts.
 *
 *  - Stop for this series (drawer): row read, For You card gone, series modal
 *    says "Not interested".
 *  - Undo from the drawer's Not interested list restores the card.
 *  - Series modal -> "Follow new episodes" -> the drawer's Following list shows it.
 *  - An anonymous /__data.json of the seeded series route carries no page data and
 *    none of the user's stored choice.
 */

import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import postgres from 'postgres';
import { adminTest as test, expect } from './fixtures/auth';
import { gotoHydrated } from './helpers/cold-load';

const TEST_USER = (process.env.TEST_USER || 'TestUser').toLowerCase();
const SERIES_TITLE = 'Lantern Quay Mysteries';
const STOP_LABEL = 'Stop for this series';

interface Seed {
    userId: string;
    seriesId: string;
    seasonId: string;
    episodeIds: string[];
    notificationId: string;
}

let sql: postgres.Sql;

test.beforeAll(() => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error('DATABASE_URL is required to seed the series');
    sql = postgres(databaseUrl, { max: 2, connect_timeout: 10 });
});

test.afterAll(async () => {
    await sql.end({ timeout: 5 });
});

/** The user row exists once the app has served the test identity a request. */
async function resolveUserId(page: Page): Promise<string> {
    await page.request.get('/api/for-you/new-episodes');
    const rows = await sql<{ id: string }[]>`
        SELECT id::text AS id FROM users WHERE username = ${TEST_USER}
    `;
    if (!rows[0]) throw new Error(`test user ${TEST_USER} was not created`);
    return rows[0].id;
}

async function seed(page: Page): Promise<Seed> {
    const userId = await resolveUserId(page);
    const seriesId = randomUUID();
    const seasonId = randomUUID();
    const episodeIds = [randomUUID(), randomUUID(), randomUUID()];
    await sql`
        INSERT INTO media_items (id, title, media_type, status)
        VALUES (${seriesId}::uuid, ${SERIES_TITLE}, 'tv', 'active')
    `;
    await sql`
        INSERT INTO provider_metadata (media_id, provider, metadata)
        VALUES (${seriesId}::uuid, 'tmdb', ${sql.json({ status: 'Returning Series' })})
    `;
    await sql`
        INSERT INTO media_items (id, title, media_type, status, parent_id, season_number)
        VALUES (${seasonId}::uuid, 'Season 1', 'season', 'active', ${seriesId}::uuid, 1)
    `;
    // Two old episodes, watched on different days; the third arrived two days ago.
    const specs = [
        { premiereDaysAgo: 90, addedDaysAgo: 80, watchedDaysAgo: 40 as number | null },
        { premiereDaysAgo: 85, addedDaysAgo: 78, watchedDaysAgo: 38 as number | null },
        { premiereDaysAgo: 2, addedDaysAgo: 1.5, watchedDaysAgo: null },
    ];
    for (const [i, spec] of specs.entries()) {
        const id = episodeIds[i]!;
        await sql`
            INSERT INTO media_items
                (id, title, media_type, status, parent_id, season_number, episode_number,
                 premiere_date, has_files, library_added_at)
            VALUES
                (${id}::uuid, ${`Quay ${i + 1}`}, 'episode', 'active', ${seasonId}::uuid, 1, ${i + 1},
                 (NOW() - ${spec.premiereDaysAgo} * INTERVAL '1 day')::date, true,
                 NOW() - ${spec.addedDaysAgo} * INTERVAL '1 day')
        `;
        if (spec.watchedDaysAgo !== null) {
            await sql`
                INSERT INTO user_media_state (user_id, media_id, is_watched, last_watched_at)
                VALUES (${userId}::uuid, ${id}::uuid, true,
                        NOW() - ${spec.watchedDaysAgo} * INTERVAL '1 day')
            `;
        }
    }
    const newest = episodeIds[2]!;
    const [note] = await sql<{ id: string }[]>`
        INSERT INTO user_notifications (user_id, kind, payload)
        VALUES (
            ${userId}::uuid,
            'library.new_episode',
            ${sql.json({
                mediaId: newest,
                seriesId,
                seriesTitle: SERIES_TITLE,
                episodeTitle: 'Quay 3',
                seasonNumber: 1,
                episodeNumber: 3,
                coalesceKey: `series:${seriesId}:s1`,
                reason: 'watching',
            })}
        )
        RETURNING id::text AS id
    `;
    return { userId, seriesId, seasonId, episodeIds, notificationId: note!.id };
}

async function cleanup(seed: Seed): Promise<void> {
    const steps: Array<() => Promise<unknown>> = [
        () => sql`DELETE FROM user_notifications WHERE user_id = ${seed.userId}::uuid
                  AND payload->>'seriesId' = ${seed.seriesId}`,
        () => sql`DELETE FROM user_media_flags WHERE user_id = ${seed.userId}::uuid
                  AND target_id = ${seed.seriesId}`,
        () => sql`DELETE FROM user_media_state WHERE media_id = ANY(${seed.episodeIds}::uuid[])`,
        () => sql`DELETE FROM media_items WHERE id = ANY(${seed.episodeIds}::uuid[])`,
        () => sql`DELETE FROM media_items WHERE id = ${seed.seasonId}::uuid`,
        () => sql`DELETE FROM provider_metadata WHERE media_id = ${seed.seriesId}::uuid`,
        () => sql`DELETE FROM media_items WHERE id = ${seed.seriesId}::uuid`,
    ];
    for (const step of steps) {
        // Best effort: a failed step must not hide the test's own verdict.
        await step().catch((err: Error) =>
            console.warn('[series-follow-preferences] cleanup:', err.message),
        );
    }
}

async function flagsFor(seed: Seed): Promise<string[]> {
    const rows = await sql<{ flag_type: string }[]>`
        SELECT flag_type FROM user_media_flags
        WHERE user_id = ${seed.userId}::uuid AND target_id = ${seed.seriesId}
        ORDER BY flag_type
    `;
    return rows.map((r) => r.flag_type);
}

async function isRead(seed: Seed): Promise<boolean> {
    const rows = await sql<{ read: boolean }[]>`
        SELECT read_at IS NOT NULL AS read FROM user_notifications
        WHERE id = ${seed.notificationId}::uuid
    `;
    return rows[0]?.read ?? false;
}

async function openDrawer(page: Page): Promise<void> {
    await page.getByRole('button', { name: /^Notifications/ }).click();
    await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeVisible();
}

/** The For You "New episodes available" card for the seeded series. */
function newEpisodeCard(page: Page): ReturnType<Page['locator']> {
    return page.locator('[data-new-episode-card]').filter({ hasText: SERIES_TITLE });
}

/** The series modal that is currently open. */
/** Opens a collapsed series list in the notification drawer (no-op when already open). */
async function expandList(region: Locator): Promise<void> {
    const toggle = region.getByRole('button', { expanded: false });
    if (await toggle.count()) await toggle.first().click();
    await expect(region.getByRole('button', { expanded: true })).toBeVisible();
}

async function seriesModal(page: Page): Promise<Locator> {
    const modal = page.getByRole('dialog').last();
    await expect(modal.getByRole('heading', { level: 1 })).toHaveText(SERIES_TITLE);
    return modal;
}

test.describe('series follow preferences', () => {
    let current: Seed | undefined;
    const seeded = (): Seed => {
        if (!current) throw new Error('series was not seeded');
        return current;
    };

    test.beforeEach(async ({ page }) => {
        current = await seed(page);
    });

    test.afterEach(async () => {
        if (current) await cleanup(current);
        current = undefined;
    });

    test('Stop for this series: row read, card gone, modal says Not interested; Undo restores', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await gotoHydrated(page, '/');
        await expect(newEpisodeCard(page)).toBeVisible({ timeout: 30_000 });

        await openDrawer(page);
        await page.getByRole('button', { name: STOP_LABEL, exact: true }).click();

        await expect.poll(() => isRead(seeded()), { timeout: 15_000 }).toBe(true);
        expect(await flagsFor(seeded())).toEqual(['series_excluded']);
        const drawer = page.getByRole('dialog', { name: 'Notifications' });
        const notInterested = drawer.getByRole('region', { name: 'Not interested' });
        // The list sits under the notifications, collapsed.
        await expandList(notInterested);
        await expect(notInterested.getByText(SERIES_TITLE)).toBeVisible();

        // The For You card is gone after a reload, and the series modal agrees.
        await gotoHydrated(page, '/');
        await expect(page.getByText('New episodes available')).toHaveCount(0);
        await expect(newEpisodeCard(page)).toHaveCount(0);

        // The (read) notification row still opens the series; the modal says Not interested.
        await openDrawer(page);
        await page
            .getByRole('dialog', { name: 'Notifications' })
            .getByText(SERIES_TITLE)
            .first()
            .click();
        const modal = await seriesModal(page);
        await expect(modal.getByRole('button', { name: 'Not interested, options' })).toBeVisible();

        // Close the modal, then undo from the drawer's Not interested list.
        await modal.getByRole('button', { name: 'Close', exact: true, disabled: false }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await openDrawer(page);
        await expandList(
            page
                .getByRole('dialog', { name: 'Notifications' })
                .getByRole('region', { name: 'Not interested' }),
        );
        await page
            .getByRole('dialog', { name: 'Notifications' })
            .getByRole('button', { name: `Undo: ${SERIES_TITLE}` })
            .click();
        await expect.poll(() => flagsFor(seeded()), { timeout: 15_000 }).toEqual([]);

        await gotoHydrated(page, '/');
        await expect(newEpisodeCard(page)).toBeVisible({ timeout: 30_000 });
    });

    test('series modal Follow new episodes shows in the drawer Following list', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await gotoHydrated(page, '/');
        await newEpisodeCard(page).click();
        const modal = await seriesModal(page);
        // Two watched episodes already auto-follow the series, which hides the explicit
        // Follow item: mute first, then follow explicitly.
        await modal.getByRole('button', { name: /, options$/ }).click();
        await page.getByRole('menuitem', { name: 'Not interested' }).click();
        await expect
            .poll(() => flagsFor(seeded()), { timeout: 15_000 })
            .toEqual(['series_excluded']);
        await modal.getByRole('button', { name: 'Not interested, options' }).click();
        await page.getByRole('menuitem', { name: 'Follow new episodes' }).click();
        await expect
            .poll(() => flagsFor(seeded()), { timeout: 15_000 })
            .toEqual(['series_episode_notifications']);

        await page.keyboard.press('Escape');
        await gotoHydrated(page, '/');
        await openDrawer(page);
        const following = page
            .getByRole('dialog', { name: 'Notifications' })
            .getByRole('region', { name: 'Episode notifications' });
        await expandList(following);
        await expect(following.getByText(SERIES_TITLE)).toBeVisible();
    });

    test.describe('phone viewport', () => {
        test.use({ viewport: { width: 375, height: 812 } });

        test('follow menu stays on screen and the reason line fits', async ({ page }) => {
            test.setTimeout(120_000);
            await gotoHydrated(page, '/');
            await newEpisodeCard(page).click();
            const modal = await seriesModal(page);
            const trigger = modal.getByRole('button', { name: /, options$/ });
            await expect(trigger).toBeVisible();

            const reason = modal.getByTestId('series-follow-reason');
            if (await reason.isVisible()) {
                const box = await reason.boundingBox();
                expect(box!.x + box!.width).toBeLessThanOrEqual(375);
            }

            await trigger.click();
            const menu = page.getByRole('menu');
            await expect(menu).toBeVisible();
            // Let autoUpdate/computePosition settle, then require the panel inside the viewport.
            await expect
                .poll(async () => {
                    const b = await menu.boundingBox();
                    return b
                        ? Math.max(0, -b.x, -b.y, b.x + b.width - 375, b.y + b.height - 812)
                        : -1;
                })
                .toBe(0);
        });
    });

    test('anonymous series __data.json carries neither page data nor the stored choice', async ({
        playwright,
        baseURL,
    }) => {
        const { userId, seriesId } = seeded();
        await sql`
            INSERT INTO user_media_flags (user_id, target_id, target_type, flag_type)
            VALUES (${userId}::uuid, ${seriesId}, 'series', 'series_excluded')
        `;
        // A fresh context: no session, no forward-auth headers.
        // `adminTest` sets extraHTTPHeaders and `playwright.request.newContext` inherits
        // them, so blank the identity explicitly (a blank header means no identity).
        const anonymous = await playwright.request.newContext({
            baseURL: baseURL ?? undefined,
            extraHTTPHeaders: { 'X-Forwarded-User': '', 'X-Forwarded-Groups': '' },
        });
        try {
            // Guard against a vacuous pass: this context really has no identity.
            expect((await anonymous.get('/api/user', { failOnStatusCode: false })).status()).toBe(
                401,
            );
            const response = await anonymous.get(`/library/series/${seriesId}/__data.json`, {
                failOnStatusCode: false,
                maxRedirects: 0,
            });
            const body = await response.text();
            // Redirect, 401/403 or the sign-in page: never SvelteKit page data.
            expect(response.status() === 200 && body.includes('"nodes"')).toBe(false);
            expect(body).not.toContain('"type":"data"');
            for (const leaked of [
                'preference',
                '"choice"',
                '"effective"',
                'series_excluded',
                'series_episode_notifications',
                SERIES_TITLE,
            ]) {
                expect(body.toLowerCase()).not.toContain(leaked.toLowerCase());
            }
        } finally {
            await anonymous.dispose();
        }
    });
});

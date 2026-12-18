// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Integration tests for series-progress.queries.ts against the real test
 * database. Example titles are invented.
 *
 *   npm run test:integration -- src/lib/server/database/queries/series-progress.queries.integration.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../../tests/integration/helpers/cleanup.js';
import {
    generateTestUserId,
    ensureTestUser,
} from '../../../../../tests/integration/fixtures/index.js';
import { toUserId, type UserId } from '$lib/shared/user-id.js';
import {
    denyAllAccess,
    restrictedAccess,
    unrestrictedAccess,
} from './builders/media-access-boundary.js';
import {
    listRecentlyWatchedSeriesAiringSoon,
    listSeriesFollow,
    listSeriesFollowStats,
    listSeriesInProgress,
    listSeriesInProgressTitles,
    findSeriesEpisode,
    resolveSeriesProgress,
} from './series-progress.queries.js';

interface SeedEpisode {
    season: number;
    episode: number;
    title?: string;
    hasFiles?: boolean;
    /** `YYYY-MM-DD` */
    premiere?: string | null;
    runtimeSeconds?: number;
}

interface SeededSeries {
    seriesId: string;
    /** Keyed "season-episode", e.g. "1-3". */
    ids: Map<string, string>;
}

function relativeDate(deltaDays: number): string {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return d.toISOString().split('T')[0];
}

describe('series-progress queries (integration)', () => {
    let sql: postgres.Sql;
    let userId: UserId;

    beforeAll(() => {
        sql = getTestDb();
    });
    afterAll(async () => {
        await closeTestDb();
    });
    beforeEach(async () => {
        await truncateTables(sql, TEST_TABLES.all);
        await sql`DELETE FROM upcoming_releases`;
        userId = toUserId(generateTestUserId());
        await ensureTestUser(sql, userId);
    });

    async function seedSeries(
        title: string,
        episodes: SeedEpisode[],
        opts: { ageRating?: number | null } = {},
    ): Promise<SeededSeries> {
        const seriesId = crypto.randomUUID();
        await sql`
            INSERT INTO media_items (id, title, media_type, status, has_files, age_rating)
            VALUES (${seriesId}::uuid, ${title}, 'tv', 'active', true, ${opts.ageRating ?? null})
        `;
        const seasons = new Map<number, string>();
        const ids = new Map<string, string>();
        for (const ep of episodes) {
            let seasonId = seasons.get(ep.season);
            if (!seasonId) {
                seasonId = crypto.randomUUID();
                seasons.set(ep.season, seasonId);
                await sql`
                    INSERT INTO media_items
                        (id, title, media_type, status, parent_id, season_number, has_files)
                    VALUES (${seasonId}::uuid, ${`${title} S${ep.season}`}, 'season', 'active',
                            ${seriesId}::uuid, ${ep.season}, true)
                `;
            }
            const id = crypto.randomUUID();
            ids.set(`${ep.season}-${ep.episode}`, id);
            await sql`
                INSERT INTO media_items
                    (id, title, media_type, status, parent_id, season_number, episode_number,
                     sort_order, premiere_date, has_files, runtime_seconds)
                VALUES (${id}::uuid, ${ep.title ?? `${title} ${ep.season}x${ep.episode}`},
                        'episode', 'active', ${seasonId}::uuid, ${ep.season}, ${ep.episode},
                        ${ep.episode}, ${ep.premiere ?? null}, ${ep.hasFiles ?? true},
                        ${ep.runtimeSeconds ?? 2700})
            `;
        }
        return { seriesId, ids };
    }

    async function watched(episodeId: string, minutesAgo: number): Promise<void> {
        const at = new Date(Date.now() - minutesAgo * 60_000);
        await sql`
            INSERT INTO user_media_state
                (user_id, media_id, is_watched, first_watched_at, last_watched_at, last_event_source)
            VALUES (${userId}, ${episodeId}::uuid, true, ${at}, ${at}, 'lumastra-user-mark')
        `;
    }

    async function partlyWatched(episodeId: string, positionMs: number): Promise<void> {
        await sql`
            INSERT INTO user_media_state
                (user_id, media_id, is_watched, resume_position_ms, runtime_ms, last_event_at)
            VALUES (${userId}, ${episodeId}::uuid, false, ${positionMs}, 2700000, NOW())
        `;
    }

    async function placeInGroup(episodeIds: string[], groupId: string): Promise<void> {
        await sql`INSERT INTO library_groups (id, name) VALUES (${groupId}::uuid, 'Progress Denied Group')`;
        for (const episodeId of episodeIds) {
            const fileId = crypto.randomUUID();
            await sql`INSERT INTO media_files (id, file_path, library_group_id)
                      VALUES (${fileId}::uuid, ${`/progress/${episodeId}.mkv`}, ${groupId}::uuid)`;
            await sql`INSERT INTO media_file_items (file_id, media_item_id, is_default, sort_order)
                      VALUES (${fileId}::uuid, ${episodeId}::uuid, true, 0)`;
        }
    }

    const resolve = (seriesId: string, access = unrestrictedAccess()) =>
        resolveSeriesProgress(sql, { userId, access, seriesId });

    it('offers the episode after the most recently watched one, and says where the user is', async () => {
        const s = await seedSeries('The Long Harbour', [
            { season: 1, episode: 1, title: 'Low Tide' },
            { season: 1, episode: 2, title: 'High Tide' },
            { season: 1, episode: 3, title: 'The Lighthouse Bet' },
            { season: 1, episode: 4, title: 'Slack Water' },
        ]);
        await watched(s.ids.get('1-1')!, 300);
        await watched(s.ids.get('1-2')!, 200);

        const progress = await resolve(s.seriesId);
        expect(progress).toMatchObject({
            seriesId: s.seriesId,
            seriesTitle: 'The Long Harbour',
            started: true,
            finished: false,
            episodesLeft: 2,
            nextAiring: null,
            lastWatched: {
                id: s.ids.get('1-2'),
                seasonNumber: 1,
                episodeNumber: 2,
                title: 'High Tide',
            },
            next: {
                id: s.ids.get('1-3'),
                seasonNumber: 1,
                episodeNumber: 3,
                title: 'The Lighthouse Bet',
                runtimeSeconds: 2700,
                resumePositionSeconds: null,
            },
        });
        expect(progress?.lastWatched?.watchedAt).toEqual(expect.any(String));
    });

    it('follows the most recent watch, not the furthest episode, and leaves gaps behind it', async () => {
        const s = await seedSeries('Gap Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
            { season: 1, episode: 3 },
            { season: 1, episode: 4 },
        ]);
        // E1 never watched; E3 watched, then E2 re-watched most recently.
        await watched(s.ids.get('1-3')!, 500);
        await watched(s.ids.get('1-2')!, 10);
        const progress = await resolve(s.seriesId);
        expect(progress?.lastWatched?.episodeNumber).toBe(2);
        expect(progress?.next?.episodeNumber).toBe(3);
    });

    it('ignores season 0: specials are neither offered, nor counted, nor an anchor', async () => {
        const s = await seedSeries('Special Harbour', [
            { season: 0, episode: 1, title: 'Behind the Scenes' },
            { season: 0, episode: 2, title: 'Bloopers' },
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
            { season: 1, episode: 3 },
        ]);
        await watched(s.ids.get('1-1')!, 100);
        // Watched a special AFTER the regular episode: it must not move the anchor.
        await watched(s.ids.get('0-1')!, 5);

        const progress = await resolve(s.seriesId);
        expect(progress?.lastWatched).toMatchObject({ seasonNumber: 1, episodeNumber: 1 });
        expect(progress?.next).toMatchObject({ seasonNumber: 1, episodeNumber: 2 });
        // S1E2 and S1E3, not the unwatched special S0E2.
        expect(progress?.episodesLeft).toBe(2);

        await watched(s.ids.get('1-2')!, 4);
        await watched(s.ids.get('1-3')!, 3);
        const finished = await resolve(s.seriesId);
        expect(finished).toMatchObject({ finished: true, episodesLeft: 0, next: null });
    });

    it('is finished when nothing playable is left, and an unreleased stub does not undo that', async () => {
        const s = await seedSeries('Finished Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
            { season: 2, episode: 1, hasFiles: false, premiere: relativeDate(-30) },
        ]);
        await watched(s.ids.get('1-1')!, 100);
        await watched(s.ids.get('1-2')!, 50);
        const progress = await resolve(s.seriesId);
        expect(progress).toMatchObject({
            started: true,
            finished: true,
            episodesLeft: 0,
            next: null,
            nextAiring: null,
            lastWatched: { seasonNumber: 1, episodeNumber: 2 },
        });
    });

    it('has not started a series nobody watched: no anchor, so no next episode', async () => {
        const s = await seedSeries('Fresh Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
        ]);
        const progress = await resolve(s.seriesId);
        expect(progress).toMatchObject({
            started: false,
            finished: false,
            lastWatched: null,
            next: null,
            episodesLeft: 2,
        });
    });

    it('carries the resume position of a partly watched next episode', async () => {
        const s = await seedSeries('Resume Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
        ]);
        await watched(s.ids.get('1-1')!, 100);
        await partlyWatched(s.ids.get('1-2')!, 600_000);
        const progress = await resolve(s.seriesId);
        expect(progress?.next).toMatchObject({
            seasonNumber: 1,
            episodeNumber: 2,
            resumePositionSeconds: 600,
        });
        // A peek of a few seconds is no place to resume from.
        await sql`UPDATE user_media_state SET resume_position_ms = 4000 WHERE media_id = ${s.ids.get('1-2')!}::uuid`;
        expect((await resolve(s.seriesId))?.next?.resumePositionSeconds).toBeNull();
    });

    it('reports the next announced episode from the release calendar', async () => {
        const soon = relativeDate(5);
        const later = relativeDate(20);
        const s = await seedSeries('Airing Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
            // Already out and in the library: not "airing".
            { season: 1, episode: 3, premiere: relativeDate(-2) },
            { season: 2, episode: 2, hasFiles: false, premiere: later, title: 'Episode 2' },
            { season: 2, episode: 1, hasFiles: false, premiere: soon, title: 'Neue Wellen' },
            // A special airing earlier does not count.
            { season: 0, episode: 9, hasFiles: false, premiere: relativeDate(1) },
        ]);
        await watched(s.ids.get('1-1')!, 100);
        await watched(s.ids.get('1-2')!, 90);
        await watched(s.ids.get('1-3')!, 80);

        const progress = await resolve(s.seriesId);
        expect(progress).toMatchObject({
            finished: true,
            nextAiring: {
                date: soon,
                seasonNumber: 2,
                episodeNumber: 1,
                title: 'Neue Wellen',
                episodeId: s.ids.get('2-1'),
                available: false,
            },
        });
    });

    it('nulls a placeholder title and marks an episode that is already in the library', async () => {
        const s = await seedSeries('Placeholder Harbour', [
            { season: 1, episode: 1 },
            {
                season: 1,
                episode: 2,
                hasFiles: false,
                premiere: relativeDate(3),
                title: 'Episode 2',
            },
        ]);
        await watched(s.ids.get('1-1')!, 10);
        expect((await resolve(s.seriesId))?.nextAiring).toMatchObject({
            seasonNumber: 1,
            episodeNumber: 2,
            title: null,
            available: false,
        });

        // The file arrives with a premiere date still ahead: playable now.
        await sql`UPDATE media_items SET has_files = true, premiere_date = ${relativeDate(1)} WHERE id = ${s.ids.get('1-2')!}::uuid`;
        const out = await resolve(s.seriesId);
        expect(out?.next?.episodeNumber).toBe(2);
        expect(out?.nextAiring).toMatchObject({ episodeNumber: 2, available: true });
    });

    it('answers nothing for a series the caller may not see', async () => {
        const s = await seedSeries('Hidden Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
        ]);
        await watched(s.ids.get('1-1')!, 10);
        const groupId = crypto.randomUUID();
        await placeInGroup([s.ids.get('1-1')!, s.ids.get('1-2')!], groupId);

        expect(await resolve(s.seriesId)).not.toBeNull();
        const denied = restrictedAccess({
            deniedGroupIds: [groupId],
            maxAgeRating: null,
            allowUnrated: true,
        });
        expect(await resolve(s.seriesId, denied)).toBeNull();
        expect(await resolve(s.seriesId, denyAllAccess())).toBeNull();
        expect(await resolve(crypto.randomUUID())).toBeNull();
        await sql`DELETE FROM library_groups WHERE id = ${groupId}::uuid`;
    });

    it('still finds the next episode of a series the user dismissed from Continue Watching', async () => {
        const s = await seedSeries('Dismissed Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
            { season: 1, episode: 3 },
        ]);
        await watched(s.ids.get('1-1')!, 100);
        await sql`INSERT INTO user_media_flags (target_type, target_id, user_id, flag_type)
                  VALUES ('series', ${s.seriesId}, ${userId}, 'dismissed_cw')`;

        const progress = await resolve(s.seriesId);
        expect(progress?.next?.id).toBe(s.ids.get('1-2'));
        expect(progress?.episodesLeft).toBe(2);
        // The LIST of series in progress still honours the dismissal.
        expect(
            await listSeriesInProgress(sql, {
                userId,
                access: unrestrictedAccess(),
                maxAgeDays: 0,
                limit: 10,
            }),
        ).toEqual([]);
    });

    it('does not name a last watched episode the caller can no longer see', async () => {
        const s = await seedSeries('Partly Hidden Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
            { season: 1, episode: 3 },
        ]);
        await watched(s.ids.get('1-1')!, 300);
        await watched(s.ids.get('1-2')!, 10);
        const groupId = crypto.randomUUID();
        await placeInGroup([s.ids.get('1-2')!], groupId);
        const denied = restrictedAccess({
            deniedGroupIds: [groupId],
            maxAgeRating: null,
            allowUnrated: true,
        });

        expect((await resolve(s.seriesId))?.lastWatched?.id).toBe(s.ids.get('1-2'));
        expect((await resolve(s.seriesId, denied))?.lastWatched?.id).toBe(s.ids.get('1-1'));
        await sql`DELETE FROM library_groups WHERE id = ${groupId}::uuid`;
    });

    it('applies the age limit to the series', async () => {
        const adult = await seedSeries(
            'Late Harbour',
            [
                { season: 1, episode: 1 },
                { season: 1, episode: 2 },
            ],
            { ageRating: 18 },
        );
        await watched(adult.ids.get('1-1')!, 10);
        const limited = restrictedAccess({
            deniedGroupIds: [],
            maxAgeRating: 12,
            allowUnrated: false,
        });
        expect(await resolve(adult.seriesId, limited)).toBeNull();
        expect(await resolve(adult.seriesId)).not.toBeNull();
    });

    it('answers null for a series UUID in a denied group, and for an age-capped or unrated one, each on its own', async () => {
        const make = async (title: string, ageRating: number | null) => {
            const s = await seedSeries(
                title,
                [
                    { season: 1, episode: 1 },
                    { season: 1, episode: 2 },
                ],
                { ageRating },
            );
            await watched(s.ids.get('1-1')!, 10);
            return s;
        };
        const groupId = crypto.randomUUID();
        const grouped = await make('Grouped Harbour', 6);
        await placeInGroup([grouped.ids.get('1-1')!, grouped.ids.get('1-2')!], groupId);
        const capped = await make('Capped Harbour', 18);
        const unrated = await make('Unrated Harbour', null);

        const groupDenied = restrictedAccess({
            deniedGroupIds: [groupId],
            maxAgeRating: null,
            allowUnrated: true,
        });
        const ageCapped = restrictedAccess({
            deniedGroupIds: [],
            maxAgeRating: 12,
            allowUnrated: false,
        });
        // Denied group: only the grouped series disappears.
        expect(await resolve(grouped.seriesId, groupDenied)).toBeNull();
        expect(await resolve(capped.seriesId, groupDenied)).not.toBeNull();
        expect(await resolve(unrated.seriesId, groupDenied)).not.toBeNull();
        // Age cap with unrated not allowed: the 18 and the unrated series go, the 6 stays.
        expect(await resolve(capped.seriesId, ageCapped)).toBeNull();
        expect(await resolve(unrated.seriesId, ageCapped)).toBeNull();
        expect(await resolve(grouped.seriesId, ageCapped)).not.toBeNull();
        // Both limits at once.
        const both = restrictedAccess({
            deniedGroupIds: [groupId],
            maxAgeRating: 12,
            allowUnrated: false,
        });
        for (const series of [grouped, capped, unrated]) {
            expect(await resolve(series.seriesId, both)).toBeNull();
        }
        await sql`DELETE FROM library_groups WHERE id = ${groupId}::uuid`;
    });

    it('lists the series in progress, most recently watched first, and not a finished one', async () => {
        const a = await seedSeries('Older Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
        ]);
        const b = await seedSeries('Newer Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
        ]);
        const done = await seedSeries('Done Harbour', [{ season: 1, episode: 1 }]);
        await watched(a.ids.get('1-1')!, 600);
        await watched(b.ids.get('1-1')!, 30);
        await watched(done.ids.get('1-1')!, 5);

        const ids = await listSeriesInProgress(sql, {
            userId,
            access: unrestrictedAccess(),
            maxAgeDays: 90,
            limit: 5,
        });
        expect(ids).toEqual([b.seriesId, a.seriesId]);
        // The titles, same order: a series with a series-level row only (no episode) is not listed.
        expect(
            await listSeriesInProgressTitles(sql, {
                userId,
                access: unrestrictedAccess(),
                maxAgeDays: 90,
                limit: 5,
            }),
        ).toEqual(['Newer Harbour', 'Older Harbour']);

        const groupId = crypto.randomUUID();
        await placeInGroup([b.ids.get('1-2')!], groupId);
        const denied = restrictedAccess({
            deniedGroupIds: [groupId],
            maxAgeRating: null,
            allowUnrated: true,
        });
        expect(
            await listSeriesInProgress(sql, { userId, access: denied, maxAgeDays: 90, limit: 5 }),
        ).toEqual([a.seriesId]);
        await sql`DELETE FROM library_groups WHERE id = ${groupId}::uuid`;
    });

    it('lists lately watched series with an episode announced within the window, soonest first', async () => {
        const recent = await seedSeries('Recent Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2, hasFiles: false, premiere: relativeDate(4) },
        ]);
        const sooner = await seedSeries('Sooner Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2, hasFiles: false, premiere: relativeDate(2) },
        ]);
        const old = await seedSeries('Old Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2, hasFiles: false, premiere: relativeDate(1) },
        ]);
        const far = await seedSeries('Far Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2, hasFiles: false, premiere: relativeDate(30) },
        ]);
        const unwatched = await seedSeries('Stranger Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2, hasFiles: false, premiere: relativeDate(1) },
        ]);
        await watched(recent.ids.get('1-1')!, 60 * 24 * 3);
        await watched(sooner.ids.get('1-1')!, 60 * 24 * 10);
        await watched(old.ids.get('1-1')!, 60 * 24 * 60);
        await watched(far.ids.get('1-1')!, 60);

        const list = await listRecentlyWatchedSeriesAiringSoon(sql, {
            userId,
            access: unrestrictedAccess(),
            withinDays: 7,
            watchedWithinDays: 30,
        });
        expect(list).toEqual([
            { seriesId: sooner.seriesId, date: relativeDate(2), follow: 'casual' },
            { seriesId: recent.seriesId, date: relativeDate(4), follow: 'casual' },
        ]);
        expect(list.map((e) => e.seriesId)).not.toContain(unwatched.seriesId);
    });

    describe('follow signal', () => {
        /** Weekly episodes aired `daysAgo(n)`; `watchLagDays` null = unwatched. */
        async function seedWeekly(
            title: string,
            weeks: number,
            watchLagDays: (index: number) => number | null,
        ): Promise<SeededSeries> {
            const series = await seedSeries(
                title,
                Array.from({ length: weeks }, (_, i) => ({
                    season: 1,
                    episode: i + 1,
                    premiere: relativeDate(-7 * (weeks - i)),
                })),
            );
            for (let i = 0; i < weeks; i++) {
                const lag = watchLagDays(i);
                if (lag === null) continue;
                const airedAt = new Date(`${relativeDate(-7 * (weeks - i))}T12:00:00Z`);
                const at = new Date(airedAt.getTime() + lag * 86_400_000);
                await sql`
                    INSERT INTO user_media_state
                        (user_id, media_id, is_watched, first_watched_at, last_watched_at, last_event_source)
                    VALUES (${userId}, ${series.ids.get(`1-${i + 1}`)!}::uuid, true, ${at}, ${at}, 'lumastra-user-mark')
                `;
            }
            return series;
        }

        it('counts aired recent episodes, watched ones, the median lag and the last watch', async () => {
            const s = await seedWeekly('Steady Harbour', 4, () => 1);
            // A future episode and a special do not count as aired regular episodes.
            await sql`
                INSERT INTO media_items (id, title, media_type, status, parent_id, season_number,
                                         episode_number, premiere_date, has_files)
                SELECT gen_random_uuid(), 'Future', 'episode', 'active', season.id, 1, 99,
                       ${relativeDate(3)}::date, true
                FROM media_items season WHERE season.parent_id = ${s.seriesId}::uuid
            `;
            const stats = await listSeriesFollowStats(sql, {
                userId,
                access: unrestrictedAccess(),
                seriesIds: [s.seriesId],
            });
            const got = stats.get(s.seriesId)!;
            expect(got).toMatchObject({ recentAired: 4, recentWatched: 4 });
            // Watched 1 day after air at noon UTC: 1.5 days after the air day's midnight.
            expect(got.medianLagDays).toBeCloseTo(1.5, 1);
            expect(got.lastWatchedAt).toBeInstanceOf(Date);
        });

        it('classifies a regular, a casual and a lapsed series', async () => {
            const regular = await seedWeekly('Regular Harbour', 5, () => 0);
            // Watches late (median 20 days) and one behind.
            const casual = await seedWeekly('Casual Harbour', 5, (i) => (i < 2 ? 20 : null));
            // Old history only: aired 200+ days ago is outside the window, watched long ago.
            const lapsed = await seedSeries('Lapsed Harbour', [
                { season: 1, episode: 1, premiere: relativeDate(-400) },
                { season: 1, episode: 2, premiere: relativeDate(-390) },
            ]);
            await watched(lapsed.ids.get('1-1')!, 60 * 24 * 200);
            const never = await seedSeries('Never Harbour', [
                { season: 1, episode: 1, premiere: relativeDate(-10) },
            ]);
            const follow = await listSeriesFollow(sql, {
                userId,
                access: unrestrictedAccess(),
                seriesIds: [regular.seriesId, casual.seriesId, lapsed.seriesId, never.seriesId],
            });
            expect(follow.get(regular.seriesId)).toBe('regular');
            expect(follow.get(casual.seriesId)).toBe('casual');
            expect(follow.get(lapsed.seriesId)).toBe('lapsed');
            // Never watched: the series is in the answer, with nothing watched.
            expect(follow.get(never.seriesId)).toBe('lapsed');
        });

        it('leaves out episodes the caller may not see, and everything for a deny-all caller', async () => {
            const s = await seedWeekly('Guarded Harbour', 3, () => 0);
            const groupId = crypto.randomUUID();
            await placeInGroup([s.ids.get('1-1')!], groupId);
            const denied = restrictedAccess({
                deniedGroupIds: [groupId],
                maxAgeRating: null,
                allowUnrated: true,
            });
            const stats = await listSeriesFollowStats(sql, {
                userId,
                access: denied,
                seriesIds: [s.seriesId],
            });
            expect(stats.get(s.seriesId)).toMatchObject({ recentAired: 2, recentWatched: 2 });
            expect(
                (
                    await listSeriesFollowStats(sql, {
                        userId,
                        access: denyAllAccess(),
                        seriesIds: [s.seriesId],
                    })
                ).size,
            ).toBe(0);
            await sql`DELETE FROM library_groups WHERE id = ${groupId}::uuid`;
        });

        it('puts a regular series first in the airing-soon list', async () => {
            const casual = await seedWeekly('Casual Harbour', 3, (i) => (i === 2 ? 0 : null));
            const regular = await seedWeekly('Regular Harbour', 3, () => 0);
            for (const s of [casual, regular]) {
                await seedAiring(s.seriesId, regular === s ? 5 : 1);
            }
            const list = await listRecentlyWatchedSeriesAiringSoon(sql, {
                userId,
                access: unrestrictedAccess(),
                withinDays: 7,
                watchedWithinDays: 30,
            });
            expect(list.map((e) => [e.seriesId, e.follow])).toEqual([
                [regular.seriesId, 'regular'],
                [casual.seriesId, 'casual'],
            ]);
        });

        it('among regular series puts the one watched closest to air time first', async () => {
            const prompt = await seedWeekly('Prompt Harbour', 3, () => 0);
            const slow = await seedWeekly('Slow Harbour', 3, () => 3);
            // The slower one airs first, yet the promptly watched series leads.
            await seedAiring(slow.seriesId, 1);
            await seedAiring(prompt.seriesId, 5);
            const list = await listRecentlyWatchedSeriesAiringSoon(sql, {
                userId,
                access: unrestrictedAccess(),
                withinDays: 7,
                watchedWithinDays: 30,
            });
            expect(list.map((e) => e.seriesId)).toEqual([prompt.seriesId, slow.seriesId]);
            expect(list.every((e) => e.follow === 'regular')).toBe(true);
        });

        async function seedAiring(seriesId: string, inDays: number): Promise<void> {
            const [season] = await sql<{ id: string }[]>`
                SELECT id FROM media_items WHERE parent_id = ${seriesId}::uuid AND media_type = 'season'
            `;
            await sql`
                INSERT INTO media_items
                    (id, title, media_type, status, parent_id, season_number, episode_number,
                     sort_order, premiere_date, has_files)
                VALUES (gen_random_uuid(), 'Next', 'episode', 'active', ${season.id}::uuid, 1, 50,
                        50, ${relativeDate(inDays)}::date, false)
            `;
        }
    });

    it('findSeriesEpisode gives a named episode, watched or ahead of the next one', async () => {
        const s = await seedSeries('Named Harbour', [
            { season: 1, episode: 1 },
            { season: 1, episode: 2, title: 'Second Tide' },
            { season: 1, episode: 3 },
            { season: 1, episode: 4 },
        ]);
        await watched(s.ids.get('1-1')!, 300);
        await watched(s.ids.get('1-3')!, 200);
        const ask = (episode: number, access = unrestrictedAccess()) =>
            findSeriesEpisode(sql, { userId, access, seriesId: s.seriesId, season: 1, episode });
        expect(await ask(3)).toMatchObject({ id: s.ids.get('1-3'), watched: true });
        expect(await ask(2)).toMatchObject({ title: 'Second Tide', watched: false });
        expect(await ask(4)).toMatchObject({ id: s.ids.get('1-4') });
        expect(await ask(9)).toBeNull();
        expect(await ask(2, denyAllAccess())).toBeNull();
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Year in review against real Postgres: the journey (each stretch of the year's
 * leading title, episodes rolled up to their series), the minimum-viewing
 * cutoff, and the per-year dismissal.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../tests/integration/helpers/cleanup.js';
import { ensureTestUser } from '../../../../tests/integration/fixtures/user.fixtures.js';
import { toUserId, type UserId } from '$lib/shared/user-id.js';

let sql: postgres.Sql;

const { mockGetTestSql } = vi.hoisted(() => {
    // Pin APP_TIMEZONE (read from TZ at module load) for the midnight case.
    process.env.TZ = 'Europe/Berlin';
    return { mockGetTestSql: vi.fn() };
});

vi.mock('../database/connection.js', async (importActual) => {
    const actual = await importActual<typeof import('../database/connection.js')>();
    return { ...actual, getDb: () => mockGetTestSql() };
});

import { buildYearInReview } from './year-in-review.service.js';
import { personalStatsService } from './personal-stats.service.js';
import {
    restrictedAccess,
    unrestrictedAccess,
} from '../database/queries/builders/media-access-boundary.js';
import {
    dismissYearInReview,
    isYearInReviewDismissed,
} from '../database/queries/year-in-review.queries.js';

const YEAR = 2025;
let userId: UserId;

async function mediaItem(
    title: string,
    mediaType: 'movie' | 'tv' | 'season' | 'episode',
    parentId?: string,
): Promise<string> {
    const id = randomUUID();
    await sql`
        INSERT INTO media_items (id, title, media_type, status, has_files, parent_id)
        VALUES (${id}::uuid, ${title}, ${mediaType}, 'active', true, ${parentId ?? null})
    `;
    return id;
}

/** A series with one season and `count` episodes; returns the episode ids. */
async function series(title: string, count: number): Promise<{ id: string; episodes: string[] }> {
    const id = await mediaItem(title, 'tv');
    const season = await mediaItem(`${title} S1`, 'season', id);
    const episodes: string[] = [];
    for (let i = 0; i < count; i++) {
        episodes.push(await mediaItem(`${title} E${i + 1}`, 'episode', season));
    }
    return { id, episodes };
}

/** One session on the 15th of `month` at noon UTC (clear of timezone edges). */
async function watch(
    mediaId: string,
    mediaType: 'movie' | 'episode',
    month: number,
    hours: number,
): Promise<void> {
    await sql`
        INSERT INTO watch_history (
            user_id, media_id, media_type, title, session_start_time,
            completion_percentage, actual_watch_time_seconds, status
        ) VALUES (
            ${userId}::uuid, ${mediaId}::uuid, ${mediaType}, 'Title',
            ${new Date(Date.UTC(YEAR, month - 1, 15, 12))}, 95,
            ${Math.round(hours * 3600)}, 'completed'
        )
    `;
}

beforeAll(() => {
    sql = getTestDb() as unknown as postgres.Sql;
    mockGetTestSql.mockReturnValue(sql);
});

afterAll(async () => {
    await closeTestDb();
});

beforeEach(async () => {
    await truncateTables(sql, [
        ...TEST_TABLES.media,
        ...TEST_TABLES.watchStatus,
        ...TEST_TABLES.userData,
        'user_year_in_review_dismissals',
    ]);
    userId = toUserId(randomUUID());
    await ensureTestUser(sql, userId);
});

describe('year in review (Integration)', () => {
    it('tells the year as a journey of leading titles, months of one title merged', async () => {
        const drama = await series('Drama Show', 4);
        const comedy = await series('Comedy Show', 2);
        const film = await mediaItem('A Film', 'movie');

        await watch(drama.episodes[0], 'episode', 3, 2);
        await watch(drama.episodes[1], 'episode', 3, 2);
        await watch(drama.episodes[2], 'episode', 4, 4);
        await watch(comedy.episodes[0], 'episode', 6, 3);
        await watch(comedy.episodes[1], 'episode', 6, 2);
        await watch(film, 'movie', 6, 2);
        // February: a stray half hour, under the threshold (a 24th of the year).
        await watch(drama.episodes[3], 'episode', 2, 0.5);

        const review = await buildYearInReview(userId, YEAR, unrestrictedAccess(), 'v1');
        expect(review).not.toBeNull();
        expect(
            review!.journey.map((s) => [s.fromMonth, s.toMonth, s.title.title, s.title.mediaType]),
        ).toEqual([
            [3, 4, 'Drama Show', 'series'],
            [6, 6, 'Comedy Show', 'series'],
        ]);
        expect(review!.journey[0].title.id).toBe(drama.id);
        expect(review!.journey[0].title.watchTimeMs).toBe(8 * 3_600_000);
        expect(review!.topShows.map((s) => s.title)).toEqual(['Drama Show', 'Comedy Show']);
        expect(review!.topShows[0].episodesWatched).toBe(4);
        expect(review!.topMovies.map((s) => s.title)).toEqual(['A Film']);
        expect(review!.watchTimeMs).toBe(15.5 * 3_600_000);
        expect(review!.topShows[0].images.poster.href).toBe(
            `/api/v1/media/${drama.id}/images/poster`,
        );
    });

    it('does not count an episode without a series as a movie', async () => {
        const orphan = await mediaItem('Lost Episode', 'episode');
        await watch(orphan, 'episode', 5, 6);
        const candidates = await personalStatsService.getYearJourneyCandidates(
            userId,
            YEAR,
            unrestrictedAccess(),
        );
        expect(candidates).toEqual([]);
    });

    it("falls back to the next visible title when a month's leader is out of bounds", async () => {
        const adult = await series('Adult Show', 3);
        const family = await series('Family Show', 1);
        await sql`UPDATE media_items SET age_rating = 18 WHERE id = ${adult.id}::uuid`;
        await sql`UPDATE media_items SET age_rating = 6 WHERE id = ${family.id}::uuid`;
        // May: the adult show leads with 6 h, the family show has 1 h. The adult
        // show takes all three of June's top slots' worth of time alone.
        await watch(adult.episodes[0], 'episode', 5, 3);
        await watch(adult.episodes[1], 'episode', 5, 3);
        await watch(family.episodes[0], 'episode', 5, 1);
        await watch(adult.episodes[2], 'episode', 6, 4);

        const kid = restrictedAccess({ deniedGroupIds: [], maxAgeRating: 12, allowUnrated: false });
        const candidates = await personalStatsService.getYearJourneyCandidates(userId, YEAR, kid);
        expect(candidates.map((c) => [c.month, c.title])).toEqual([[5, 'Family Show']]);
        // The month's total is still the user's whole viewing of that month.
        expect(candidates[0].monthSeconds).toBe(7 * 3600);

        const all = await personalStatsService.getYearJourneyCandidates(
            userId,
            YEAR,
            unrestrictedAccess(),
        );
        expect(all.map((c) => [c.month, c.title])).toEqual([
            [5, 'Adult Show'],
            [5, 'Family Show'],
            [6, 'Adult Show'],
        ]);
    });

    it('cuts the year at local midnight (APP_TIMEZONE), not UTC', async () => {
        const film = await mediaItem('New Year Film', 'movie');
        // 00:30 on 1 January in Berlin is still the old year in UTC.
        await sql`
            INSERT INTO watch_history (
                user_id, media_id, media_type, title, session_start_time,
                completion_percentage, actual_watch_time_seconds, status
            ) VALUES (
                ${userId}::uuid, ${film}::uuid, 'movie', 'Title',
                make_timestamptz(${YEAR + 1}, 1, 1, 0, 30, 0, 'Europe/Berlin'), 95, 7200, 'completed'
            )
        `;
        const old = await personalStatsService.getYearJourneyCandidates(
            userId,
            YEAR,
            unrestrictedAccess(),
        );
        expect(old).toEqual([]);
        const next = await personalStatsService.getYearJourneyCandidates(
            userId,
            YEAR + 1,
            unrestrictedAccess(),
        );
        expect(next.map((c) => [c.month, c.title])).toEqual([[1, 'New Year Film']]);
    });

    it('finds the biggest binge day, finished series and dropped series', async () => {
        const binged = await series('Binged Show', 5);
        const dropped = await series('Dropped Show', 8);
        // 15 May: four episodes of one show in a day; June has one more.
        for (const ep of binged.episodes.slice(0, 4)) await watch(ep, 'episode', 5, 0.5);
        await watch(binged.episodes[4], 'episode', 6, 0.5);
        await watch(dropped.episodes[0], 'episode', 2, 1);
        await watch(dropped.episodes[1], 'episode', 2, 1);

        // Watched state: every episode of the binged show, the last in June;
        // two of the dropped show's eight, untouched since February.
        const state = async (ep: string, month: number): Promise<void> => {
            const at = new Date(Date.UTC(YEAR, month - 1, 15));
            await sql`
                INSERT INTO user_media_state (user_id, media_id, is_watched, last_watched_at, last_event_at)
                VALUES (${userId}::uuid, ${ep}::uuid, true, ${at}, ${at})
            `;
        };
        for (const ep of binged.episodes) await state(ep, 6);
        for (const ep of dropped.episodes.slice(0, 2)) await state(ep, 2);

        const h = await personalStatsService.getYearHighlights(userId, YEAR, unrestrictedAccess());
        expect(h.binge).toMatchObject({ episodes: 4, date: `${YEAR}-05-15` });
        expect(h.binge?.show.title).toBe('Binged Show');
        expect(h.finished.map((t) => t.title)).toEqual(['Binged Show']);
        expect(h.abandoned.map((a) => [a.show.title, a.watched, a.total])).toEqual([
            ['Dropped Show', 2, 8],
        ]);
    });

    it('does not re-finish an old show on a rewatch, and hides out-of-bounds shows', async () => {
        const old = await series('Old Show', 2);
        const hidden = await series('Hidden Show', 4);
        const visible = await series('Visible Show', 3);
        await sql`UPDATE media_items SET age_rating = 18 WHERE id = ${hidden.id}::uuid`;
        await sql`UPDATE media_items SET age_rating = 6 WHERE id IN (${old.id}::uuid, ${visible.id}::uuid)`;

        // Old Show was finished in 2022; one episode is rewatched this year.
        await watch(old.episodes[0], 'episode', 4, 1);
        for (const ep of old.episodes) {
            await sql`
                INSERT INTO user_media_state (user_id, media_id, is_watched, first_watched_at, last_watched_at, last_event_at)
                VALUES (${userId}::uuid, ${ep}::uuid, true, ${new Date(Date.UTC(2022, 2, 1))},
                    ${new Date(Date.UTC(YEAR, 3, 15))}, ${new Date(Date.UTC(YEAR, 3, 15))})
            `;
        }
        // The hidden show has the bigger binge day and is fully watched.
        for (const ep of hidden.episodes) {
            await watch(ep, 'episode', 7, 0.5);
            await sql`
                INSERT INTO user_media_state (user_id, media_id, is_watched, first_watched_at, last_watched_at)
                VALUES (${userId}::uuid, ${ep}::uuid, true, ${new Date(Date.UTC(YEAR, 6, 15))}, ${new Date(Date.UTC(YEAR, 6, 15))})
            `;
        }
        for (const ep of visible.episodes) await watch(ep, 'episode', 8, 0.5);

        const all = await personalStatsService.getYearHighlights(
            userId,
            YEAR,
            unrestrictedAccess(),
        );
        expect(all.finished.map((t) => t.title)).toEqual(['Hidden Show']);
        expect(all.binge?.show.title).toBe('Hidden Show');

        const kid = restrictedAccess({ deniedGroupIds: [], maxAgeRating: 12, allowUnrated: false });
        const restricted = await personalStatsService.getYearHighlights(userId, YEAR, kid);
        expect(restricted.finished).toEqual([]);
        expect(restricted.binge?.show.title).toBe('Visible Show');
        expect(restricted.titles.map((t) => t.title).sort()).toEqual(['Old Show', 'Visible Show']);
    });

    it('picks the top-billed actor and the director, only from visible titles', async () => {
        const films: string[] = [];
        for (let i = 0; i < 4; i++) films.push(await mediaItem(`Film ${i}`, 'movie'));
        // A sixth-billed extra on all four films must not beat the lead of three.
        for (const [i, film] of films.entries()) {
            const lead = i === 3 ? 'Someone Else' : 'Lead Actor';
            const cast = [lead, `B${i}`, `C${i}`, `D${i}`, `E${i}`, 'Crowd Extra'];
            for (const name of cast) {
                await sql`INSERT INTO media_people (media_id, name, role) VALUES (${film}::uuid, ${name}, 'actor')`;
            }
            await watch(film, 'movie', 3 + i, 2);
        }
        for (const film of films.slice(0, 2)) {
            await sql`INSERT INTO media_people (media_id, name, role) VALUES (${film}::uuid, 'The Director', 'director')`;
        }

        const all = await personalStatsService.getYearHighlights(
            userId,
            YEAR,
            unrestrictedAccess(),
        );
        expect(all.actor?.name).toBe('Lead Actor');
        expect(all.actor?.titles).toHaveLength(3);
        expect(all.director?.name).toBe('The Director');

        // Hide one of the lead's films: two left is under the threshold.
        await sql`UPDATE media_items SET age_rating = 18 WHERE id = ${films[0]}::uuid`;
        const kid = restrictedAccess({ deniedGroupIds: [], maxAgeRating: 12, allowUnrated: true });
        const restricted = await personalStatsService.getYearHighlights(userId, YEAR, kid);
        expect(restricted.titles.map((t) => t.title)).not.toContain('Film 0');
        expect(restricted.actor).toBeUndefined();
        expect(restricted.director).toBeUndefined();
    });

    it('builds every number from visible video only', async () => {
        const films: string[] = [];
        for (let i = 0; i < 3; i++) films.push(await mediaItem(`Kids Film ${i}`, 'movie'));
        const secret = await mediaItem('Secret Film', 'movie');
        await sql`UPDATE media_items SET age_rating = 6 WHERE id = ANY(${films}::uuid[])`;
        await sql`UPDATE media_items SET age_rating = 18 WHERE id = ${secret}::uuid`;
        for (const [i, film] of films.entries()) await watch(film, 'movie', 3 + i, 2);
        await watch(secret, 'movie', 6, 10);
        // Ten hours of music: never part of the video year.
        const track = randomUUID();
        await sql`
            INSERT INTO media_items (id, title, media_type, status, has_files)
            VALUES (${track}::uuid, 'Album Track', 'track', 'active', true)
        `;
        await sql`
            INSERT INTO watch_history (
                user_id, media_id, media_type, title, session_start_time,
                completion_percentage, actual_watch_time_seconds, status
            ) VALUES (
                ${userId}::uuid, ${track}::uuid, 'track', 'Album Track',
                ${new Date(Date.UTC(YEAR, 6, 15, 12))}, 100, ${10 * 3600}, 'completed'
            )
        `;

        const all = await buildYearInReview(userId, YEAR, unrestrictedAccess(), 'v1');
        expect(all?.watchTimeMs).toBe(16 * 3600 * 1000);
        expect(all?.titlesWatched).toBe(4);
        expect(all?.moviesWatched).toBe(4);

        const kid = restrictedAccess({ deniedGroupIds: [], maxAgeRating: 12, allowUnrated: false });
        const review = await buildYearInReview(userId, YEAR, kid, 'v1');
        expect(review?.watchTimeMs).toBe(6 * 3600 * 1000);
        expect(review?.titlesWatched).toBe(3);
        expect(review?.moviesWatched).toBe(3);
        expect(review?.episodesWatched).toBe(0);
        const json = JSON.stringify(review);
        expect(json).not.toContain('Secret Film');
        expect(json).not.toContain(secret);
        expect(json).not.toContain('Album Track');

        // Two visible films are under the minimum, whatever was hidden.
        await sql`UPDATE media_items SET age_rating = 18 WHERE id = ${films[0]}::uuid`;
        expect(await buildYearInReview(userId, YEAR, kid, 'v1')).toBeNull();
    });

    it('keeps the streak inside the year', async () => {
        const film = await mediaItem('Daily Film', 'movie');
        const at = async (date: Date): Promise<void> => {
            await sql`
                INSERT INTO watch_history (
                    user_id, media_id, media_type, title, session_start_time,
                    completion_percentage, actual_watch_time_seconds, status
                ) VALUES (${userId}::uuid, ${film}::uuid, 'movie', 'Title', ${date}, 50, 1800, 'completed')
            `;
        };
        // Five days before New Year, then 1–3 January: the year's streak is 3.
        for (let d = 27; d <= 31; d++) await at(new Date(Date.UTC(YEAR - 1, 11, d, 12)));
        for (let d = 1; d <= 3; d++) await at(new Date(Date.UTC(YEAR, 0, d, 12)));
        await at(new Date(Date.UTC(YEAR, 4, 10, 12)));

        const h = await personalStatsService.getYearHighlights(userId, YEAR, unrestrictedAccess());
        expect(h.rhythm.longestStreakDays).toBe(3);
    });

    it('finishes and drops series at the rule edges, most recent finish first', async () => {
        const state = async (
            ep: string,
            watched: boolean,
            first: Date | null,
            last: Date,
        ): Promise<void> => {
            await sql`
                INSERT INTO user_media_state (user_id, media_id, is_watched, first_watched_at, last_watched_at, last_event_at)
                VALUES (${userId}::uuid, ${ep}::uuid, ${watched}, ${first}, ${last}, ${last})
            `;
        };
        const d = (month: number, day = 15): Date => new Date(Date.UTC(YEAR, month - 1, day));

        // Finished in February; an unwatched special and an episode without
        // files do not keep it open. Two episodes in a day is no binge.
        const specials = await series('Specials Show', 2);
        const s0 = await mediaItem('Specials Show S0', 'season', specials.id);
        await sql`UPDATE media_items SET season_number = 0 WHERE id = ${s0}::uuid`;
        await mediaItem('Special', 'episode', s0);
        const noFile = await mediaItem(
            'Missing',
            'episode',
            (
                await sql<
                    { parent_id: string }[]
                >`SELECT parent_id::text FROM media_items WHERE id = ${specials.episodes[0]}::uuid`
            )[0].parent_id,
        );
        await sql`UPDATE media_items SET has_files = false WHERE id = ${noFile}::uuid`;
        for (const ep of specials.episodes) {
            await watch(ep, 'episode', 2, 0.5);
            await state(ep, true, d(2), d(2));
        }
        // Finished in March, one episode rewatched in November: stays behind June.
        const early = await series('Early Done', 2);
        await watch(early.episodes[0], 'episode', 3, 0.5);
        await state(early.episodes[0], true, d(3), d(11));
        await state(early.episodes[1], true, d(3), d(3));
        const late = await series('Late Done', 2);
        await sql`UPDATE media_items SET year = 1999 WHERE id = ${late.id}::uuid`;
        await sql`UPDATE media_items SET year = 2024 WHERE id = ANY(${late.episodes}::uuid[])`;
        await watch(late.episodes[0], 'episode', 6, 0.5);
        for (const ep of late.episodes) await state(ep, true, d(6), d(6));

        // Dropped: 6+ episodes, half or less watched, idle for 60 days.
        const dropped = async (
            title: string,
            total: number,
            watched: number,
            last: Date,
        ): Promise<void> => {
            const show = await series(title, total);
            await watch(show.episodes[0], 'episode', 2, 0.5);
            for (const ep of show.episodes.slice(0, watched)) await state(ep, true, d(2), last);
        };
        await dropped('Five Show', 5, 1, d(2));
        await dropped('Half Show', 6, 3, d(2));
        await dropped('More Show', 6, 4, d(2));
        await dropped('Recent Show', 8, 2, d(12, 1));

        const h = await personalStatsService.getYearHighlights(userId, YEAR, unrestrictedAccess());
        expect(h.finished.map((t) => t.title)).toEqual([
            'Late Done',
            'Early Done',
            'Specials Show',
        ]);
        expect(h.abandoned.map((a) => [a.show.title, a.watched, a.total])).toEqual([
            ['Half Show', 3, 6],
        ]);
        expect(h.binge).toBeUndefined();
        // A series is dated by its own year, never an episode's.
        expect(h.titles.find((t) => t.title === 'Late Done')?.year).toBe(1999);
    });

    it('has no review for a year with too little viewing', async () => {
        const film = await mediaItem('Short', 'movie');
        await watch(film, 'movie', 7, 2);
        expect(await buildYearInReview(userId, YEAR, unrestrictedAccess(), 'v1')).toBeNull();
    });

    it('remembers a dismissal per year, idempotently', async () => {
        expect(await isYearInReviewDismissed(sql, userId, YEAR)).toBe(false);
        await dismissYearInReview(sql, userId, YEAR);
        await dismissYearInReview(sql, userId, YEAR);
        expect(await isYearInReviewDismissed(sql, userId, YEAR)).toBe(true);
        expect(await isYearInReviewDismissed(sql, userId, YEAR + 1)).toBe(false);
    });
});

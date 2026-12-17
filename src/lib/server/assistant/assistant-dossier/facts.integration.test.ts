// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Integration tests for the dossier facts against the real test database.
 * Example titles are invented.
 *
 *   npm run test:integration -- src/lib/server/assistant/assistant-dossier/facts.integration.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../../tests/integration/setup/test-database.js';
import { truncateTables, TEST_TABLES } from '../../../../../tests/integration/helpers/cleanup.js';
import {
    generateTestUserId,
    ensureTestUser,
} from '../../../../../tests/integration/fixtures/index.js';
import { toUserId, type UserId } from '$lib/shared/user-id.js';
import type { SearchAccessContext } from '$lib/server/utils/search-access-context.js';
import { computeDossierFacts, loadRecentPlays, type DossierFacts } from './facts.js';
import { renderDossier } from './render.js';

const uuid = (): string => crypto.randomUUID();

const OPEN = {
    series: 'Harbour Lights',
    movieLiked: 'Salt and Iron',
    movieDisliked: 'Red Cellar',
    rewatched: 'Paper Moon',
    dropped: 'Marsh Division',
    finished: 'Tide Kings',
    artist: 'Neon Harbor',
    channel: 'Orb Sport 1',
};
const DENIED = {
    series: 'Hidden Sea',
    movie: 'Secret Cellar',
    rewatched: 'Locked Paper Moon',
    artist: 'Locked Chorus',
    watchlist: 'Locked Wish',
};
const MATURE = {
    series: 'Grown-up Saga',
    movie: 'Mature Tale',
    liked: 'Midnight Ledger',
};

function everything(facts: DossierFacts): string {
    return JSON.stringify(facts) + renderDossier(facts, facts.size);
}

describe('computeDossierFacts (integration)', () => {
    let sql: postgres.Sql;
    let userId: UserId;
    let deniedGroupId: string;
    let viewer: SearchAccessContext;

    const ctx = (over: Partial<SearchAccessContext> = {}): SearchAccessContext => ({
        username: null,
        deniedGroupIds: null,
        ageRating: null,
        liveTvAllowed: true,
        showUnavailableMedia: true,
        ...over,
    });

    // ---- seed helpers -------------------------------------------------------

    async function item(
        title: string,
        mediaType: string,
        opts: {
            parent?: string;
            season?: number;
            episode?: number;
            ageRating?: number | null;
            runtimeSeconds?: number;
            hasFiles?: boolean;
        } = {},
    ): Promise<string> {
        const id = uuid();
        await sql`
            INSERT INTO media_items
                (id, title, media_type, status, has_files, age_rating, parent_id,
                 season_number, episode_number, runtime_seconds)
            VALUES (${id}::uuid, ${title}, ${mediaType}, 'active', ${opts.hasFiles ?? true},
                    ${opts.ageRating ?? null}, ${opts.parent ?? null}, ${opts.season ?? null},
                    ${opts.episode ?? null}, ${opts.runtimeSeconds ?? null})
        `;
        return id;
    }

    async function series(
        title: string,
        episodeCount: number,
        opts: { ageRating?: number | null } = {},
    ): Promise<{ id: string; episodes: string[] }> {
        const id = await item(title, 'tv', { ageRating: opts.ageRating });
        const season = await item(`${title} S1`, 'season', { parent: id, season: 1 });
        const episodes: string[] = [];
        for (let n = 1; n <= episodeCount; n++) {
            episodes.push(
                await item(`${title} 1x${n}`, 'episode', {
                    parent: season,
                    season: 1,
                    episode: n,
                }),
            );
        }
        return { id, episodes };
    }

    async function denyFiles(ids: string[]): Promise<void> {
        for (const mediaId of ids) {
            const fileId = uuid();
            await sql`INSERT INTO media_files (id, file_path, library_group_id)
                      VALUES (${fileId}::uuid, ${`/dossier/${mediaId}.mkv`}, ${deniedGroupId}::uuid)`;
            await sql`INSERT INTO media_file_items (file_id, media_item_id, is_default, sort_order)
                      VALUES (${fileId}::uuid, ${mediaId}::uuid, true, 0)`;
        }
    }

    async function state(
        mediaId: string,
        opts: { daysAgo: number; count?: number; favourite?: boolean },
    ): Promise<void> {
        const at = new Date(Date.now() - opts.daysAgo * 86_400_000);
        await sql`
            INSERT INTO user_media_state
                (user_id, media_id, is_watched, watch_count, first_watched_at, last_watched_at,
                 last_event_at, is_favorite)
            VALUES (${userId}, ${mediaId}::uuid, true, ${opts.count ?? 1}, ${at}, ${at}, ${at},
                    ${opts.favourite ?? null})
        `;
    }

    async function rate(mediaId: string, rating: number): Promise<void> {
        await sql`INSERT INTO user_ratings (user_id, media_id, rating)
                  VALUES (${userId}, ${mediaId}::uuid, ${rating})`;
    }

    async function listen(trackId: string, plays: number, skips: number): Promise<void> {
        for (let i = 0; i < plays + skips; i++) {
            const at = new Date(Date.now() - (i + 1) * 86_400_000);
            await sql`
                INSERT INTO music_listen_events
                    (user_id, track_id, started_at, duration_ms, was_skipped, created_at)
                VALUES (${userId}, ${trackId}::uuid, ${at}, 180000, ${i >= plays}, ${at})
            `;
        }
    }

    async function music(artistName: string): Promise<{ track: string }> {
        const artist = await item(artistName, 'artist', { hasFiles: false });
        const album = await item(`${artistName} Album`, 'album', {
            parent: artist,
            hasFiles: false,
        });
        const track = await item(`${artistName} Song`, 'track', { parent: album });
        return { track };
    }

    // ---- seed ---------------------------------------------------------------

    beforeAll(async () => {
        sql = getTestDb();
        await truncateTables(sql, [
            ...TEST_TABLES.all,
            'music_listen_events',
            'livetv_channel_watch_history',
            'livetv_channels',
            'library_groups',
        ]);
        userId = toUserId(generateTestUserId());
        await ensureTestUser(sql, userId);
        deniedGroupId = uuid();
        await sql`INSERT INTO library_groups (id, name) VALUES (${deniedGroupId}::uuid, 'Dossier Denied Group')`;
        viewer = ctx();

        await sql`INSERT INTO user_playback_preferences
                    (user_id, audio_language, subtitle_language, subtitles_enabled, autoplay_next_episode)
                  VALUES (${userId}, 'de', 'de', false, true)`;

        // Open series: two of four episodes watched in the last days.
        const open = await series(OPEN.series, 4);
        await state(open.episodes[0], { daysAgo: 3 });
        await state(open.episodes[1], { daysAgo: 1 });
        // Dropped: two of three watched 100 days ago.
        const dropped = await series(OPEN.dropped, 3);
        await state(dropped.episodes[0], { daysAgo: 101 });
        await state(dropped.episodes[1], { daysAgo: 100 });
        // Finished: nothing left, neither open nor dropped; every episode played twice.
        const finished = await series(OPEN.finished, 3);
        for (const ep of finished.episodes) await state(ep, { daysAgo: 20, count: 2 });
        // Denied library group: the user watched it, but may not see it any more.
        const denied = await series(DENIED.series, 4);
        await denyFiles(denied.episodes);
        await state(denied.episodes[0], { daysAgo: 2 });
        // Above the age ceiling.
        const mature = await series(MATURE.series, 4, { ageRating: 18 });
        await state(mature.episodes[0], { daysAgo: 2 });

        // Movies: ratings, a rewatch, a favourite.
        const liked = await item(OPEN.movieLiked, 'movie', { runtimeSeconds: 6300 });
        const disliked = await item(OPEN.movieDisliked, 'movie', { runtimeSeconds: 5400 });
        const rewatched = await item(OPEN.rewatched, 'movie', { runtimeSeconds: 7200 });
        const deniedMovie = await item(DENIED.movie, 'movie');
        const deniedRewatch = await item(DENIED.rewatched, 'movie');
        const matureMovie = await item(MATURE.movie, 'movie', { ageRating: 18 });
        const matureLiked = await item(MATURE.liked, 'movie', { ageRating: 16 });
        await denyFiles([deniedMovie, deniedRewatch]);
        await state(liked, { daysAgo: 5, favourite: true });
        await state(disliked, { daysAgo: 9 });
        await state(rewatched, { daysAgo: 12, count: 3 });
        await state(deniedMovie, { daysAgo: 1 });
        await state(deniedRewatch, { daysAgo: 4, count: 4 });
        await state(matureMovie, { daysAgo: 1 });
        await state(matureLiked, { daysAgo: 6 });
        await rate(liked, 9);
        await rate(disliked, 2);
        await rate(deniedMovie, 10);
        await rate(matureMovie, 10);
        await rate(matureLiked, 9);

        // Watchlist and flags.
        const wished = await item('Glass Harbour', 'movie');
        const deniedWish = await item(DENIED.watchlist, 'movie');
        await denyFiles([deniedWish]);
        const [playlist] = await sql<{ id: number }[]>`
            INSERT INTO playlists (user_id, name, playlist_type)
            VALUES (${userId}, 'Watchlist', 'watchlist') RETURNING id`;
        let position = 0;
        for (const [mediaId, name] of [
            [wished, 'Glass Harbour'],
            [deniedWish, DENIED.watchlist],
        ] as const) {
            await sql`INSERT INTO playlist_items (playlist_id, title, position, media_id)
                      VALUES (${playlist.id}, ${name}, ${position++}, ${mediaId}::uuid)`;
        }
        await sql`INSERT INTO user_media_flags (user_id, target_id, target_type, flag_type)
                  VALUES (${userId}, ${dropped.id}, 'series', 'series_excluded'),
                         (${userId}, ${denied.id}, 'series', 'series_excluded'),
                         (${userId}, ${deniedMovie}, 'movie', 'dismissed_cw'),
                         (${userId}, ${open.episodes[1]}, 'episode', 'dismissed_cw'),
                         (${userId}, ${denied.episodes[0]}, 'episode', 'dismissed_cw')`;

        // Habits: sessions on a TV, plus one too short to count.
        for (let i = 0; i < 6; i++) {
            await sql`INSERT INTO watch_history
                        (user_id, media_type, session_start_time, actual_watch_time_seconds,
                         device_name, client_name, status)
                      VALUES (${userId}, 'episode', ${new Date(Date.now() - (i + 1) * 86_400_000)},
                              2400, 'Living Room TV', 'Lumastra tvOS', 'completed')`;
        }
        await sql`INSERT INTO watch_history
                    (user_id, media_type, session_start_time, actual_watch_time_seconds,
                     device_name, client_name, status)
                  VALUES (${userId}, 'movie', ${new Date(Date.now() - 2 * 86_400_000)}, 30,
                          'Too Short Phone', 'Lumastra Web', 'completed')`;

        // Music: one visible artist, one in the denied group.
        const visible = await music(OPEN.artist);
        const locked = await music(DENIED.artist);
        await denyFiles([locked.track]);
        await listen(visible.track, 5, 1);
        await listen(locked.track, 9, 0);

        // Live TV.
        const channel = await item(OPEN.channel, 'tvchannel', { hasFiles: false });
        await sql`INSERT INTO livetv_channels (id, m3u_url) VALUES (${channel}::uuid, 'http://example.invalid/1.m3u8')`;
        for (let i = 0; i < 3; i++) {
            await sql`INSERT INTO livetv_channel_watch_history (user_id, channel_id, watched_at)
                      VALUES (${userId}, ${channel}::uuid, ${new Date(Date.now() - (i + 1) * 86_400_000)})`;
        }
    });

    afterAll(async () => {
        await closeTestDb();
    });

    // ---- tests --------------------------------------------------------------

    it('collects every section for an unrestricted viewer (positive control)', async () => {
        const facts = await computeDossierFacts(sql, userId, viewer, 'large');

        expect(facts.preferences).toMatchObject({
            audioLanguage: 'de',
            subtitlesEnabled: false,
            autoplayNext: true,
        });

        // Habits: the 30-second session does not count.
        expect(facts.habits?.sessions).toBe(6);
        expect(facts.habits?.devices.map((d) => d.label)).toEqual(['Living Room TV']);

        expect(facts.likes.map((r) => [r.title, r.rating])).toEqual(
            expect.arrayContaining([
                [OPEN.movieLiked, 9],
                [DENIED.movie, 10],
            ]),
        );
        expect(facts.dislikes.map((r) => r.title)).toEqual([OPEN.movieDisliked]);

        expect(facts.openSeries.map((s) => s.title)).toContain(OPEN.series);
        const open = facts.openSeries.find((s) => s.title === OPEN.series);
        expect(open).toMatchObject({ lastEpisode: 'S1E2', episodesLeft: 2 });
        // Neither the dropped nor the finished series is open.
        expect(facts.openSeries.map((s) => s.title)).not.toContain(OPEN.dropped);
        expect(facts.openSeries.map((s) => s.title)).not.toContain(OPEN.finished);

        const dropped = facts.dropped.find((s) => s.title === OPEN.dropped);
        expect(dropped).toMatchObject({ lastEpisode: 'S1E2', episodesWatched: 2, rating: null });
        expect(facts.dropped.map((s) => s.title)).not.toContain(OPEN.finished);

        expect(facts.rewatches.map((r) => [r.title, r.times])).toEqual(
            expect.arrayContaining([
                [OPEN.finished, 2],
                [OPEN.rewatched, 3],
            ]),
        );
        expect(facts.movies.map((m) => m.title)).toContain(OPEN.movieLiked);
        expect(facts.typicalMovieMinutes).toBeGreaterThan(0);
        expect(facts.watchlist.map((w) => w.title)).toContain('Glass Harbour');
        expect(facts.favourites.map((f) => f.title)).toEqual([OPEN.movieLiked]);
        expect(facts.mutedSeries.map((s) => s.title)).toContain(OPEN.dropped);
        expect(facts.hiddenFromContinueWatching.map((s) => s.title)).toContain(DENIED.movie);
        // A dismissed EPISODE is read as its series (once), and only if the series is visible.
        expect(facts.hiddenFromContinueWatching.map((s) => s.title)).toContain(OPEN.series);
        expect(
            facts.hiddenFromContinueWatching.filter((s) => s.title === OPEN.series),
        ).toHaveLength(1);
        // Finished movies and series, newest first; the open and dropped ones are not among them.
        const finished = facts.recentlyFinished.map((r) => r.title);
        expect(finished).toEqual(expect.arrayContaining([OPEN.movieLiked, OPEN.finished]));
        expect(finished).not.toContain(OPEN.series);
        expect(finished).not.toContain(OPEN.dropped);
        expect(facts.failedSections).toEqual([]);

        expect(facts.music?.artists.map((a) => [a.name, a.plays, a.skips])).toEqual(
            expect.arrayContaining([
                [OPEN.artist, 5, 1],
                [DENIED.artist, 9, 0],
            ]),
        );
        expect(facts.liveTv?.map((c) => [c.name, c.views])).toEqual([[OPEN.channel, 3]]);
    });

    it('never contains a title from a library group the user may not see', async () => {
        const restricted = ctx({ deniedGroupIds: [deniedGroupId] });
        for (const size of ['compact', 'large'] as const) {
            const facts = await computeDossierFacts(sql, userId, restricted, size);
            const text = everything(facts);
            for (const hidden of Object.values(DENIED)) expect(text).not.toContain(hidden);
            // The rest of the dossier is still there.
            expect(text).toContain(OPEN.series);
            expect(text).toContain(OPEN.movieLiked);
            expect(text).toContain(OPEN.artist);
            expect(facts.recentlyFinished.map((r) => r.title)).not.toContain(DENIED.movie);
        }
        const open = await computeDossierFacts(sql, userId, viewer, 'large');
        for (const hidden of [DENIED.series, DENIED.movie, DENIED.rewatched, DENIED.artist]) {
            expect(everything(open)).toContain(hidden);
        }
    });

    it('never contains a title above the age ceiling', async () => {
        const limited = ctx({ ageRating: { maxAgeRating: 12, allowUnrated: true } });
        for (const size of ['compact', 'large'] as const) {
            const facts = await computeDossierFacts(sql, userId, limited, size);
            const text = everything(facts);
            for (const hidden of Object.values(MATURE)) expect(text).not.toContain(hidden);
            expect(text).toContain(OPEN.series);
        }
        const open = await computeDossierFacts(sql, userId, viewer, 'large');
        for (const hidden of Object.values(MATURE)) expect(everything(open)).toContain(hidden);
    });

    it('an access boundary that denies everything yields an empty dossier', async () => {
        const facts = await computeDossierFacts(
            sql,
            userId,
            ctx({
                deniedGroupIds: [deniedGroupId],
                ageRating: { maxAgeRating: -1, allowUnrated: false },
            }),
            'large',
        );
        expect(facts.likes).toEqual([]);
        expect(facts.openSeries).toEqual([]);
        expect(facts.music?.artists ?? []).toEqual([]);
    });

    it('compact computes only the [C] sections', async () => {
        const facts = await computeDossierFacts(sql, userId, viewer, 'compact');
        expect(facts.openSeries.length).toBeGreaterThan(0);
        expect(facts.likes.length).toBeGreaterThan(0);
        expect(facts.music).not.toBeNull();
        expect(facts.liveTv).not.toBeNull();
        expect(facts.dropped).toEqual([]);
        expect(facts.rewatches).toEqual([]);
        expect(facts.watchlist).toEqual([]);
        expect(facts.mutedSeries).toEqual([]);
    });

    it('leaves Live TV out for a user who may not see it', async () => {
        const facts = await computeDossierFacts(
            sql,
            userId,
            ctx({ liveTvAllowed: false }),
            'large',
        );
        expect(facts.liveTv).toBeNull();
        expect(everything(facts)).not.toContain(OPEN.channel);
    });

    it('renders the same bytes twice for unchanged data', async () => {
        const a = renderDossier(await computeDossierFacts(sql, userId, viewer, 'large'), 'large');
        const b = renderDossier(await computeDossierFacts(sql, userId, viewer, 'large'), 'large');
        expect(b).toBe(a);
    });

    it('another user gets nothing of this user', async () => {
        const other = toUserId(generateTestUserId());
        await ensureTestUser(sql, other);
        const facts = await computeDossierFacts(sql, other, viewer, 'large');
        expect(facts.likes).toEqual([]);
        expect(facts.openSeries).toEqual([]);
        expect(facts.habits).toBeNull();
        expect(facts.music).toBeNull();
        expect(renderDossier(facts, 'large')).toContain('COLD START');
    });

    it('loadRecentPlays lists the last 24 hours through the access boundary', async () => {
        const now = Date.now();
        const recentOpen = await item('Today Harbour', 'movie');
        const recentDenied = await item('Today Locked', 'movie');
        await denyFiles([recentDenied]);
        for (const id of [recentOpen, recentDenied]) {
            await sql`INSERT INTO user_media_state
                        (user_id, media_id, is_watched, watch_count, last_watched_at, last_event_at)
                      VALUES (${userId}, ${id}::uuid, true, 1, ${new Date(now - 3_600_000)}, ${new Date(now - 3_600_000)})`;
        }
        const plays = await loadRecentPlays(sql, userId, ctx({ deniedGroupIds: [deniedGroupId] }));
        const titles = plays.map((p) => p.title);
        expect(titles).toContain('Today Harbour');
        expect(titles).not.toContain('Today Locked');
        // Plays from days ago are not recent.
        expect(titles).not.toContain(OPEN.movieLiked);
        const all = await loadRecentPlays(sql, userId, viewer);
        expect(all.map((p) => p.title)).toContain('Today Locked');
    });
});

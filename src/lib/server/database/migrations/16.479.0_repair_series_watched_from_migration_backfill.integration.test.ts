// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import { MIGRATIONS } from '../migrate-schema.js';
import { getTestDb } from '../../../../../tests/integration/setup/test-database.js';
import {
    ensureTestUser,
    generateTestUserId,
} from '../../../../../tests/integration/fixtures/index.js';
import { rebuildStateFromEvents } from '../../services/watch-state-rebuilder.service.js';

const OLD = '2026-01-10T00:00:00Z';
const migration = MIGRATIONS.find((m) => m.version === '16.479.0');

interface StateRow {
    is_watched: boolean;
    watch_count: number;
    last_event_source: string | null;
}

async function seedMedia(
    db: postgres.Sql,
    mediaType: string,
    title: string,
    opts: { parentId?: string; seasonNumber?: number | null; createdAt?: string } = {},
): Promise<string> {
    const id = crypto.randomUUID();
    await db`INSERT INTO media_items (id, title, media_type, status, parent_id, season_number, created_at)
             VALUES (${id}::uuid, ${title}, ${mediaType}, 'active', ${opts.parentId ?? null},
                     ${opts.seasonNumber ?? null}, ${opts.createdAt ?? OLD})`;
    return id;
}

async function seedSeries(
    db: postgres.Sql,
    title: string,
    regular: number,
    specials = 0,
): Promise<{ id: string; episodes: string[]; specials: string[] }> {
    const id = await seedMedia(db, 'tv', title);
    const episodes: string[] = [];
    const specialIds: string[] = [];
    if (regular > 0) {
        const season = await seedMedia(db, 'season', `${title} S1`, {
            parentId: id,
            seasonNumber: 1,
        });
        for (let i = 0; i < regular; i++) {
            episodes.push(await seedMedia(db, 'episode', `${title} E${i}`, { parentId: season }));
        }
    }
    if (specials > 0) {
        const season = await seedMedia(db, 'season', `${title} S0`, {
            parentId: id,
            seasonNumber: 0,
        });
        for (let i = 0; i < specials; i++) {
            specialIds.push(await seedMedia(db, 'episode', `${title} X${i}`, { parentId: season }));
        }
    }
    return { id, episodes, specials: specialIds };
}

async function seedEvent(
    db: postgres.Sql,
    userId: string,
    mediaId: string,
    source: string,
    eventType: string,
    occurredAt: string,
): Promise<void> {
    await db`INSERT INTO user_media_events (user_id, media_id, event_type, source, occurred_at, recorded_at)
             VALUES (${userId}::uuid, ${mediaId}::uuid, ${eventType}, ${source},
                     ${occurredAt}::timestamptz, ${occurredAt}::timestamptz)`;
}

async function seedState(
    db: postgres.Sql,
    userId: string,
    mediaId: string,
    lastEventSource: string,
    watched = true,
): Promise<void> {
    await db`INSERT INTO user_media_state (user_id, media_id, is_watched, watch_count, last_event_source, last_event_at)
             VALUES (${userId}::uuid, ${mediaId}::uuid, ${watched}, 1, ${lastEventSource}, now())`;
}

async function watchEpisodes(
    db: postgres.Sql,
    userId: string,
    episodes: string[],
    n: number,
): Promise<void> {
    for (const ep of episodes.slice(0, n)) {
        await seedState(db, userId, ep, 'jellyfin-sync');
    }
}

async function stateOf(
    db: postgres.Sql,
    userId: string,
    mediaId: string,
): Promise<StateRow | undefined> {
    const [row] = await db<StateRow[]>`
        SELECT is_watched, watch_count, last_event_source FROM user_media_state
        WHERE user_id = ${userId}::uuid AND media_id = ${mediaId}::uuid`;
    return row;
}

async function events(
    db: postgres.Sql,
    userId: string,
    mediaId: string,
): Promise<{ source: string; repudiated: boolean }[]> {
    return db<{ source: string; repudiated: boolean }[]>`
        SELECT source, repudiated_at IS NOT NULL AS repudiated FROM user_media_events
        WHERE user_id = ${userId}::uuid AND media_id = ${mediaId}::uuid ORDER BY occurred_at`;
}

async function runMigration(db: postgres.Sql): Promise<void> {
    await db.begin(async (tx) => {
        await migration!.up(tx);
    });
}

describe('16.479.0 repair series-level watched rows from the migration backfill', () => {
    const userIds: string[] = [];
    const mediaIds: string[] = [];
    afterAll(async () => {
        const db = getTestDb();
        await db`DELETE FROM media_items WHERE id = ANY(${mediaIds}::uuid[])`;
        await db`DELETE FROM users WHERE id = ANY(${userIds}::uuid[])`;
    });

    async function user(db: postgres.Sql): Promise<string> {
        const id = generateTestUserId();
        await ensureTestUser(db, id);
        userIds.push(id);
        return id;
    }

    it('is registered', () => {
        expect(migration?.name).toBe('repair_series_watched_from_migration_backfill');
    });

    it('repudiates and removes barely-watched series, keeps the rest, and is idempotent', async () => {
        const db = getTestDb();
        const [a, b, c, d, e, f, g] = await Promise.all([
            user(db),
            user(db),
            user(db),
            user(db),
            user(db),
            user(db),
            user(db),
        ]);

        const empty = await seedSeries(db, 'Hollow Lantern Saga', 0);
        const big = await seedSeries(db, 'Copper Tide Chronicles', 10, 2);
        const syncOnly = await seedSeries(db, 'Quiet Harbour Days', 4);
        const userMarked = await seedSeries(db, 'Ember Orchard', 6);
        const mixed = await seedSeries(db, 'Salt Meadow Nights', 6);
        mediaIds.push(empty.id, big.id, syncOnly.id, userMarked.id, mixed.id);

        // No episodes at all: two users carry the Jellyfin "played" flag.
        for (const u of [a, b]) {
            await seedEvent(db, u, empty.id, 'migration', 'mark_watched', '2026-01-27T15:45:30Z');
            await seedState(db, u, empty.id, 'migration');
        }

        // 10 regular episodes (+2 specials): A watched 0 (but both specials), B 3, C all 10.
        const plan: [string, number][] = [
            [a, 0],
            [b, 3],
            [c, 10],
        ];
        for (const [u, n] of plan) {
            await seedEvent(db, u, big.id, 'migration', 'mark_watched', '2026-01-27T15:45:30Z');
            await seedState(db, u, big.id, 'migration');
            await watchEpisodes(db, u, big.episodes, n);
        }
        await watchEpisodes(db, a, big.specials, 2);

        // A series-level row from the live Jellyfin sync: not a migration row.
        await seedEvent(
            db,
            d,
            syncOnly.id,
            'jellyfin-sync',
            'mark_watched',
            '2026-03-01T10:00:00Z',
        );
        await seedState(db, d, syncOnly.id, 'jellyfin-sync');

        // Migration event, then the user marks the series watched themselves.
        await seedEvent(db, e, userMarked.id, 'migration', 'mark_watched', '2026-01-27T15:45:30Z');
        await seedEvent(
            db,
            e,
            userMarked.id,
            'lumastra-user-mark',
            'mark_watched',
            '2026-05-01T09:00:00Z',
        );
        await seedState(db, e, userMarked.id, 'lumastra-user-mark');

        // Migration event is the newest, an older Jellyfin verdict says watched: stays watched.
        await seedEvent(db, f, mixed.id, 'jellyfin-sync', 'mark_watched', '2026-01-20T10:00:00Z');
        await seedEvent(db, f, mixed.id, 'migration', 'mark_watched', '2026-01-27T15:45:30Z');
        await seedState(db, f, mixed.id, 'migration');
        // ... and one where the older Jellyfin verdict says unwatched: ends unwatched.
        await seedEvent(db, g, mixed.id, 'jellyfin-sync', 'mark_unwatched', '2026-01-20T10:00:00Z');
        await seedEvent(db, g, mixed.id, 'migration', 'mark_watched', '2026-01-27T15:45:30Z');
        await seedState(db, g, mixed.id, 'migration');

        await runMigration(db);

        // Repaired: state gone, events repudiated and still in the log.
        for (const [u, m] of [
            [a, empty.id],
            [b, empty.id],
            [a, big.id],
            [b, big.id],
        ]) {
            expect(await stateOf(db, u, m)).toBeUndefined();
            expect(await events(db, u, m)).toEqual([{ source: 'migration', repudiated: true }]);
        }

        // Untouched: C watched everything, the sync row, the user mark.
        expect(await stateOf(db, c, big.id)).toMatchObject({
            is_watched: true,
            last_event_source: 'migration',
        });
        expect(await events(db, c, big.id)).toEqual([{ source: 'migration', repudiated: false }]);
        expect(await stateOf(db, d, syncOnly.id)).toMatchObject({
            is_watched: true,
            last_event_source: 'jellyfin-sync',
        });
        expect(await events(db, d, syncOnly.id)).toEqual([
            { source: 'jellyfin-sync', repudiated: false },
        ]);
        expect(await stateOf(db, e, userMarked.id)).toMatchObject({
            is_watched: true,
            last_event_source: 'lumastra-user-mark',
        });
        expect(await events(db, e, userMarked.id)).toEqual([
            { source: 'migration', repudiated: false },
            { source: 'lumastra-user-mark', repudiated: false },
        ]);

        // Remaining events of other sources: the verdict is re-arbitrated.
        expect(await stateOf(db, f, mixed.id)).toMatchObject({
            is_watched: true,
            watch_count: 1,
            last_event_source: 'jellyfin-sync',
        });
        expect(await stateOf(db, g, mixed.id)).toMatchObject({
            is_watched: false,
            watch_count: 0,
            last_event_source: 'jellyfin-sync',
        });
        expect(await events(db, g, mixed.id)).toEqual([
            { source: 'jellyfin-sync', repudiated: false },
            { source: 'migration', repudiated: true },
        ]);

        // Idempotent: a second run changes nothing, not even repudiated_at.
        const snapshot = async (): Promise<string> =>
            JSON.stringify([
                await db`SELECT id, repudiated_at FROM user_media_events WHERE user_id = ANY(${userIds}::uuid[]) ORDER BY id`,
                await db`SELECT * FROM user_media_state WHERE user_id = ANY(${userIds}::uuid[]) ORDER BY user_id, media_id`,
            ]);
        const before = await snapshot();
        await runMigration(db);
        expect(await snapshot()).toBe(before);

        // A rebuild from the event log neither resurrects repaired rows nor
        // disagrees with the repaired rows that kept events.
        for (const [u, m] of [
            [a, empty.id],
            [b, empty.id],
            [a, big.id],
            [b, big.id],
        ]) {
            await rebuildStateFromEvents(db, { userId: u, mediaId: m } as never);
            expect(await stateOf(db, u, m)).toBeUndefined();
        }
        for (const u of [f, g]) {
            const before = await stateOf(db, u, mixed.id);
            await rebuildStateFromEvents(db, { userId: u, mediaId: mixed.id } as never);
            expect(await stateOf(db, u, mixed.id)).toMatchObject({
                is_watched: before!.is_watched,
                watch_count: before!.watch_count,
                last_event_source: before!.last_event_source,
            });
        }
        for (const [u, m, watched] of [
            [c, big.id, true],
            [d, syncOnly.id, true],
            [e, userMarked.id, true],
        ] as const) {
            await rebuildStateFromEvents(db, { userId: u, mediaId: m } as never);
            expect((await stateOf(db, u, m))?.is_watched).toBe(watched);
        }
    });
});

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
import { MigrationSystem } from '../migration-system.js';
import { rebuildStateFromEvents } from '../../services/watch-state-rebuilder.service.js';

const OLD = '2026-01-10T00:00:00Z';
const migration = MIGRATIONS.find((m) => m.version === '16.479.0');

type StateRow = Record<string, unknown>;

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
    opts: { seasonNumber?: number | null; lateEpisodes?: number } = {},
): Promise<{ id: string; episodes: string[]; specials: string[] }> {
    const id = await seedMedia(db, 'tv', title);
    const episodes: string[] = [];
    const specialIds: string[] = [];
    if (regular > 0 || (opts.lateEpisodes ?? 0) > 0) {
        const season = await seedMedia(db, 'season', `${title} S1`, {
            parentId: id,
            seasonNumber: opts.seasonNumber === undefined ? 1 : opts.seasonNumber,
        });
        for (let i = 0; i < regular; i++) {
            episodes.push(await seedMedia(db, 'episode', `${title} E${i}`, { parentId: season }));
        }
        // Added after the baseline cutoff: not part of the denominator.
        for (let i = 0; i < (opts.lateEpisodes ?? 0); i++) {
            episodes.push(
                await seedMedia(db, 'episode', `${title} L${i}`, {
                    parentId: season,
                    createdAt: '2026-03-01T00:00:00Z',
                }),
            );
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
    favourite: boolean | null = null,
): Promise<void> {
    await db`INSERT INTO user_media_state (user_id, media_id, is_watched, watch_count, last_event_source, last_event_at,
                                           first_watched_at, last_watched_at, is_favorite)
             VALUES (${userId}::uuid, ${mediaId}::uuid, ${watched}, 1, ${lastEventSource}, now(),
                     now(), now(), ${favourite})`;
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
        SELECT * FROM user_media_state
        WHERE user_id = ${userId}::uuid AND media_id = ${mediaId}::uuid`;
    return row;
}

async function events(
    db: postgres.Sql,
    userId: string,
    mediaId: string,
): Promise<{ source: string; event_type: string; repudiated: boolean }[]> {
    return db<{ source: string; event_type: string; repudiated: boolean }[]>`
        SELECT source, event_type, repudiated_at IS NOT NULL AS repudiated FROM user_media_events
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

    it('repairs barely-watched series durably, keeps the rest, and is idempotent', async () => {
        const db = getTestDb();
        const u = {
            a: await user(db),
            b: await user(db),
            c: await user(db),
            d: await user(db),
            e: await user(db),
            f: await user(db),
            g: await user(db),
            h: await user(db),
            i: await user(db),
            j: await user(db),
            k: await user(db),
        };
        const migrationEvent = (user: string, media: string) =>
            seedEvent(db, user, media, 'migration', 'mark_watched', '2026-01-27T15:45:30Z');

        const empty = await seedSeries(db, 'Hollow Lantern Saga', 0);
        const big = await seedSeries(db, 'Copper Tide Chronicles', 10, 2);
        const syncOnly = await seedSeries(db, 'Quiet Harbour Days', 4);
        const userMarked = await seedSeries(db, 'Ember Orchard', 6);
        const mixed = await seedSeries(db, 'Salt Meadow Nights', 6);
        const cutoff = await seedSeries(db, 'Late Bloom Gardens', 4, 0, { lateEpisodes: 6 });
        const nullSeason = await seedSeries(db, 'Nameless Season Tales', 4, 0, {
            seasonNumber: null,
        });
        const half = await seedSeries(db, 'Even Split Chronicle', 10);
        const snapped = await seedSeries(db, 'Frozen Ledger', 5);
        const fav = await seedSeries(db, 'Cherished Moss', 5);
        mediaIds.push(
            ...[
                empty,
                big,
                syncOnly,
                userMarked,
                mixed,
                cutoff,
                nullSeason,
                half,
                snapped,
                fav,
            ].map((s) => s.id),
        );

        // No episodes at all: two users carry the Jellyfin "played" flag.
        for (const who of [u.a, u.b]) {
            await migrationEvent(who, empty.id);
            await seedState(db, who, empty.id, 'migration');
        }

        // 10 regular episodes (+2 specials): A watched 0 (but both specials), B 3, C all 10.
        const plan: [string, number][] = [
            [u.a, 0],
            [u.b, 3],
            [u.c, 10],
        ];
        for (const [who, n] of plan) {
            await migrationEvent(who, big.id);
            await seedState(db, who, big.id, 'migration');
            await watchEpisodes(db, who, big.episodes, n);
        }
        await watchEpisodes(db, u.a, big.specials, 2);

        // A series-level row from the live Jellyfin sync: not a migration row.
        await seedEvent(
            db,
            u.d,
            syncOnly.id,
            'jellyfin-sync',
            'mark_watched',
            '2026-03-01T10:00:00Z',
        );
        await seedState(db, u.d, syncOnly.id, 'jellyfin-sync');

        // Migration event, then the user marks the series watched themselves.
        await migrationEvent(u.e, userMarked.id);
        await seedEvent(
            db,
            u.e,
            userMarked.id,
            'lumastra-user-mark',
            'mark_watched',
            '2026-05-01T09:00:00Z',
        );
        await seedState(db, u.e, userMarked.id, 'lumastra-user-mark');

        // Migration row, but a live Jellyfin event remains: skipped, nothing changes.
        await seedEvent(db, u.f, mixed.id, 'jellyfin-sync', 'mark_watched', '2026-01-20T10:00:00Z');
        await migrationEvent(u.f, mixed.id);
        await seedState(db, u.f, mixed.id, 'migration');

        // Cutoff: 4 baseline + 6 later episodes. Watching 2 of the 4 is exactly 50 %
        // of the baseline (kept); counting the later ones it would be 20 % (repaired).
        await migrationEvent(u.g, cutoff.id);
        await seedState(db, u.g, cutoff.id, 'migration');
        await watchEpisodes(db, u.g, cutoff.episodes, 2);

        // A season with NULL season_number counts as season 1: 3 of 4 watched is kept
        // (were it ignored, the denominator would be 0 and the row repaired).
        await migrationEvent(u.h, nullSeason.id);
        await seedState(db, u.h, nullSeason.id, 'migration');
        await watchEpisodes(db, u.h, nullSeason.episodes, 3);

        // Exactly 5 of 10 is kept.
        await migrationEvent(u.i, half.id);
        await seedState(db, u.i, half.id, 'migration');
        await watchEpisodes(db, u.i, half.episodes, 5);

        // A compacted pair: the snapshot is repudiated with the migration event.
        await migrationEvent(u.j, snapped.id);
        await seedEvent(
            db,
            u.j,
            snapped.id,
            'compaction',
            'state_snapshot',
            '2026-06-12T00:00:00Z',
        );
        await seedState(db, u.j, snapped.id, 'migration');

        // A favourite: the favourite survives, the watched state is cleared.
        await migrationEvent(u.k, fav.id);
        await seedState(db, u.k, fav.id, 'migration', true, true);

        const untouched: [string, string][] = [
            [u.c, big.id],
            [u.d, syncOnly.id],
            [u.e, userMarked.id],
            [u.f, mixed.id],
            [u.g, cutoff.id],
            [u.h, nullSeason.id],
            [u.i, half.id],
        ];
        const stateBefore = await Promise.all(untouched.map(([w, m]) => stateOf(db, w, m)));
        const eventsBefore = await Promise.all(untouched.map(([w, m]) => events(db, w, m)));

        // Through MigrationSystem: schema_migrations row, checksum, drift check.
        await db`DELETE FROM schema_migrations WHERE version = '16.479.0'`;
        const system = new MigrationSystem(db);
        await system.applyMigration(migration!);
        const [recorded] = await db<{ checksum: string; success: boolean }[]>`
            SELECT checksum, success FROM schema_migrations WHERE version = '16.479.0'`;
        expect(recorded).toEqual({ checksum: migration!.checksum, success: true });

        // Repaired: state gone, events repudiated and still in the log.
        const repaired: [string, string][] = [
            [u.a, empty.id],
            [u.b, empty.id],
            [u.a, big.id],
            [u.b, big.id],
            [u.j, snapped.id],
        ];
        for (const [who, media] of repaired) {
            expect(await stateOf(db, who, media)).toBeUndefined();
            for (const ev of await events(db, who, media)) expect(ev.repudiated).toBe(true);
        }
        expect(await events(db, u.j, snapped.id)).toEqual([
            { source: 'migration', event_type: 'mark_watched', repudiated: true },
            { source: 'compaction', event_type: 'state_snapshot', repudiated: true },
        ]);

        // The favourite stays, with the watched state cleared.
        expect(await stateOf(db, u.k, fav.id)).toMatchObject({
            is_favorite: true,
            is_watched: false,
            watch_count: 0,
            resume_position_ms: 0,
            first_watched_at: null,
            last_watched_at: null,
            last_event_at: null,
            last_event_source: null,
        });
        expect(await events(db, u.k, fav.id)).toEqual([
            { source: 'migration', event_type: 'mark_watched', repudiated: true },
        ]);

        // Untouched rows and their events are identical, row for row.
        for (const [n, [who, media]] of untouched.entries()) {
            expect(await stateOf(db, who, media)).toEqual(stateBefore[n]);
            expect(await events(db, who, media)).toEqual(eventsBefore[n]);
        }
        expect(await events(db, u.f, mixed.id)).toEqual([
            { source: 'jellyfin-sync', event_type: 'mark_watched', repudiated: false },
            { source: 'migration', event_type: 'mark_watched', repudiated: false },
        ]);

        // Idempotent: a second run changes nothing, not even repudiated_at. It also
        // goes through the runner, which takes the advisory lock and verifies the checksum.
        const snapshot = async (): Promise<string> =>
            JSON.stringify([
                await db`SELECT id, repudiated_at FROM user_media_events WHERE user_id = ANY(${userIds}::uuid[]) ORDER BY id`,
                await db`SELECT * FROM user_media_state WHERE user_id = ANY(${userIds}::uuid[]) ORDER BY user_id, media_id`,
            ]);
        const before = await snapshot();
        await system.runMigrations([migration!]);
        await runMigration(db);
        expect(await snapshot()).toBe(before);

        // A rebuild from the event log agrees with every repaired row (all gone).
        for (const [who, media] of repaired) {
            const absent = await stateOf(db, who, media);
            await rebuildStateFromEvents(db, { userId: who, mediaId: media } as never);
            expect(await stateOf(db, who, media)).toEqual(absent);
        }
        // Pairs with a live event of their own are not changed by a rebuild's view of
        // the verdict: a user mark still outranks the migration event.
        await rebuildStateFromEvents(db, { userId: u.e, mediaId: userMarked.id } as never);
        expect((await stateOf(db, u.e, userMarked.id))?.is_watched).toBe(true);
    });
});

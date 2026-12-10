// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { MIGRATIONS } from '../migrate-schema.js';
import { getTestDb } from '../../../../../tests/integration/setup/test-database.js';
import { truncateTables } from '../../../../../tests/integration/helpers/cleanup.js';
import {
    generateTestUserId,
    ensureTestUser,
} from '../../../../../tests/integration/fixtures/index.js';

describe('16.476.0 series follow drops colliding mutes', () => {
    const migration = MIGRATIONS.find((m) => m.version === '16.476.0');
    let sql: postgres.Sql;

    beforeEach(async () => {
        sql = getTestDb();
        await truncateTables(sql, [
            'user_media_flags',
            'external_ids',
            'media_items',
            'user_profiles',
            'users',
        ]);
    });

    async function series(title: string): Promise<{ id: string; tmdbId: string }> {
        const id = randomUUID();
        const tmdbId = String(100_000 + Math.floor(Math.random() * 900_000));
        await sql`
            INSERT INTO media_items (id, title, media_type, status, has_files)
            VALUES (${id}::uuid, ${title}, 'tv', 'active', true)`;
        await sql`
            INSERT INTO external_ids (media_id, provider, external_id, media_type, is_primary)
            VALUES (${id}::uuid, 'tmdb', ${tmdbId}, 'tv', true)`;
        return { id, tmdbId };
    }

    async function user(): Promise<string> {
        const id = generateTestUserId();
        await ensureTestUser(sql, id);
        return id;
    }

    async function flag(
        userId: string,
        targetId: string,
        targetType: string,
        flagType: string,
        expiresAt: Date | null = null,
    ): Promise<void> {
        await sql`
            INSERT INTO user_media_flags (user_id, target_id, target_type, flag_type, expires_at)
            VALUES (${userId}::uuid, ${targetId}, ${targetType}, ${flagType}, ${expiresAt})`;
    }

    /** The user's flags as sorted `flag_type|target_id` keys, so comparisons ignore row order. */
    async function flagsOf(userId: string): Promise<string[]> {
        const rows = await sql<{ target_id: string; flag_type: string }[]>`
            SELECT target_id, flag_type FROM user_media_flags
            WHERE user_id = ${userId}::uuid`;
        return rows.map((r) => `${r.flag_type}|${r.target_id}`).sort();
    }

    it('is registered', () => {
        expect(migration?.name).toBe('series_follow_mute_exclusive');
    });

    it('drops a mute only where the same user explicitly follows the series, and is idempotent', async () => {
        if (!migration) throw new Error('16.476.0 is not registered');
        const u = await user();
        const other = await user();

        const A = await series('Series A');
        const B = await series('Series B');
        const C = await series('Series C');
        const D = await series('Series D');
        const E = await series('Series E');

        // (a) follow + UUID mute on A: mute goes
        await flag(u, A.id, 'series', 'series_episode_notifications');
        await flag(u, A.id, 'series', 'series_excluded');
        // (b) follow on B + tv:<tmdb> mute on B: mute goes
        await flag(u, B.id, 'series', 'series_episode_notifications');
        await flag(u, `tv:${B.tmdbId}`, 'tmdb_tv', 'series_excluded');
        // (c) mute only on C: stays
        await flag(u, C.id, 'series', 'series_excluded');
        // (d) follow only on D: stays
        await flag(u, D.id, 'series', 'series_episode_notifications');
        // (e) expired follow on E + mute on E: the follow is not effective, mute stays
        await flag(
            u,
            E.id,
            'series',
            'series_episode_notifications',
            new Date(Date.now() - 60_000),
        );
        await flag(u, E.id, 'series', 'series_excluded');
        // Another user's mute on A (no follow of their own): must survive
        await flag(other, A.id, 'series', 'series_excluded');

        await sql.begin(async (tx) => {
            await migration.up(tx);
        });

        // A and B keep only the follow; C, D and E (expired follow) keep everything.
        const expected = [
            `series_episode_notifications|${A.id}`,
            `series_episode_notifications|${B.id}`,
            `series_excluded|${C.id}`,
            `series_episode_notifications|${D.id}`,
            `series_episode_notifications|${E.id}`,
            `series_excluded|${E.id}`,
        ].sort();
        expect(await flagsOf(u)).toEqual(expected);
        expect(await flagsOf(other)).toEqual([`series_excluded|${A.id}`]);

        // Second run deletes nothing.
        await sql.begin(async (tx) => {
            await migration.up(tx);
        });
        expect(await flagsOf(u)).toEqual(expected);
        expect(await flagsOf(other)).toEqual([`series_excluded|${A.id}`]);
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The database halves of the admin "new request" notice, against a real
 * PostgreSQL: the real `publishUserEvent` insert, the coalesce probe with its
 * 7-day bound, and which users count as full admins.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../tests/integration/setup/test-database.js';
import { truncateTables } from '../../../../tests/integration/helpers/cleanup.js';
import {
    ensureTestUser,
    generateTestUserId,
} from '../../../../tests/integration/fixtures/index.js';
import { publishUserEvent } from './notification-events.service.js';
import { hasRecentNotificationWithCoalesceKey } from '$lib/server/database/queries/user-notifications.queries.js';
import { listEffectiveAdminIds } from '$lib/server/database/queries/access-groups.queries.js';

const KIND = 'admin.broadcast';

describe('new-request notice: coalesce probe (integration)', () => {
    let sql: postgres.Sql;

    beforeAll(() => {
        sql = getTestDb();
    });
    beforeEach(async () => {
        await truncateTables(sql, ['user_notifications']);
    });
    afterAll(async () => {
        await truncateTables(sql, ['user_notifications']);
        await closeTestDb();
    });

    const probe = (userId: string, coalesceKey: string, kind = KIND) =>
        hasRecentNotificationWithCoalesceKey(sql, { userId, kind, coalesceKey });

    async function rowAged(userId: string, coalesceKey: string, interval: string): Promise<void> {
        await sql`
            INSERT INTO user_notifications (user_id, kind, payload, created_at)
            VALUES (${userId}::uuid, ${KIND}, ${sql.json({ coalesceKey, title: 't' })},
                    now() - ${interval}::interval)
        `;
    }

    it('a published notice is found for the same user, key and kind only', async () => {
        const admin = generateTestUserId();
        const other = generateTestUserId();
        await ensureTestUser(sql, admin);
        await ensureTestUser(sql, other);

        const outcome = await publishUserEvent({
            userId: admin,
            kind: KIND,
            data: { broadcastId: 'arr-request:5', title: 'New request', coalesceKey: 'arr-request:5' },
            skipPush: true,
            skipWebhook: true,
        });
        expect(outcome).toBe('inserted');

        expect(await probe(admin, 'arr-request:5')).toBe(true);
        expect(await probe(other, 'arr-request:5')).toBe(false);
        expect(await probe(admin, 'arr-request:6')).toBe(false);
        expect(await probe(admin, 'arr-request:5', 'request.available')).toBe(false);

        // The same request again on the same day is refused by the unique index.
        const again = await publishUserEvent({
            userId: admin,
            kind: KIND,
            data: { broadcastId: 'arr-request:5', title: 'New request', coalesceKey: 'arr-request:5' },
            skipPush: true,
            skipWebhook: true,
        });
        expect(again).toBe('conflict');
    });

    it("still finds yesterday's row, but not one older than the 7-day bound", async () => {
        const admin = generateTestUserId();
        await ensureTestUser(sql, admin);
        await rowAged(admin, 'arr-request:1', '1 day');
        await rowAged(admin, 'arr-request:2', '6 days');
        await rowAged(admin, 'arr-request:3', '8 days');

        expect(await probe(admin, 'arr-request:1')).toBe(true);
        expect(await probe(admin, 'arr-request:2')).toBe(true);
        expect(await probe(admin, 'arr-request:3')).toBe(false);
    });
});

describe('listEffectiveAdminIds (integration)', () => {
    let sql: postgres.Sql;

    beforeAll(() => {
        sql = getTestDb();
    });
    afterAll(async () => {
        await closeTestDb();
    });

    it('returns exactly the active full admins', async () => {
        await sql`UPDATE users SET is_admin = false, admin_pinned = false, groups = NULL`;
        const admin = generateTestUserId();
        const moderator = generateTestUserId();
        const disabled = generateTestUserId();
        const deleted = generateTestUserId();
        const plain = generateTestUserId();
        for (const id of [admin, moderator, disabled, deleted, plain]) {
            await ensureTestUser(sql, id);
        }
        await sql`UPDATE users SET is_admin = true, admin_pinned = true
                  WHERE id IN (${admin}::uuid, ${disabled}::uuid, ${deleted}::uuid)`;
        await sql`UPDATE users SET disabled_at = now() WHERE id = ${disabled}::uuid`;
        await sql`UPDATE users SET deleted_at = now() WHERE id = ${deleted}::uuid`;
        // A moderator is a group member without the admin group or capability.
        await sql`UPDATE users SET groups = ${['moderator']} WHERE id = ${moderator}::uuid`;

        expect(await listEffectiveAdminIds(sql, ['admin'])).toEqual([admin]);
    });
});

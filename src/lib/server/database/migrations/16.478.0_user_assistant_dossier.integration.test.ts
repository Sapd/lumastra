// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { MIGRATIONS } from '../migrate-schema.js';
import { getTestDb } from '../../../../../tests/integration/setup/test-database.js';
import {
    ensureTestUser,
    generateTestUserId,
} from '../../../../../tests/integration/fixtures/index.js';

describe('16.478.0 user_assistant_dossier', () => {
    it('is registered', () => {
        expect(MIGRATIONS.find((m) => m.version === '16.478.0')?.name).toBe(
            'user_assistant_dossier',
        );
    });

    it('has the documented columns and defaults', async () => {
        const db = getTestDb();
        const cols = await db<
            {
                column_name: string;
                data_type: string;
                is_nullable: string;
                column_default: string | null;
            }[]
        >`
            SELECT column_name, data_type, is_nullable, column_default
              FROM information_schema.columns
             WHERE table_name = 'user_assistant_dossier' ORDER BY ordinal_position`;
        const byName = Object.fromEntries(cols.map((c) => [c.column_name, c]));
        expect(Object.keys(byName)).toEqual([
            'user_id',
            'disabled',
            'hidden',
            'narrative',
            'narrative_built_at',
            'updated_at',
        ]);
        expect(byName.disabled).toMatchObject({ data_type: 'boolean', is_nullable: 'NO' });
        expect(byName.hidden).toMatchObject({ data_type: 'jsonb', is_nullable: 'NO' });
        expect(byName.narrative.is_nullable).toBe('YES');
        expect(byName.narrative_built_at.is_nullable).toBe('YES');
    });

    it('defaults a new row to on with nothing hidden, and goes with its user', async () => {
        const db = getTestDb();
        const userId = generateTestUserId();
        await ensureTestUser(db, userId);
        await db`INSERT INTO user_assistant_dossier (user_id) VALUES (${userId}::uuid)`;
        const [row] = await db<{ disabled: boolean; hidden: unknown }[]>`
            SELECT disabled, hidden FROM user_assistant_dossier WHERE user_id = ${userId}::uuid`;
        expect(row.disabled).toBe(false);
        expect(row.hidden).toEqual({ sections: [], items: [] });
        await db`DELETE FROM users WHERE id = ${userId}::uuid`;
        const left = await db`SELECT 1 FROM user_assistant_dossier WHERE user_id = ${userId}::uuid`;
        expect(left).toHaveLength(0);
    });
});

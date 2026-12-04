// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';

/**
 * Years whose year-in-review popup a user dismissed with "Don't show again".
 * Kept on the server so a dismissal on one device holds on every other.
 */
const SQL = `
    CREATE TABLE user_year_in_review_dismissals (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        year integer NOT NULL,
        dismissed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, year)
    );
`;

export const migration_16_475_0: Migration = {
    version: '16.475.0',
    name: 'year_in_review_dismissals',
    description: 'Remember which year-in-review popups each user dismissed.',
    checksum: generateMigrationChecksum(SQL),
    async up(sql): Promise<void> {
        await sql.unsafe(`SET LOCAL lock_timeout = '5s';\n${SQL}`);
    },
};

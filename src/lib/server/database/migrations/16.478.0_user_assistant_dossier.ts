// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';

/**
 * What the assistant's per-user knowledge keeps that cannot be recomputed: the
 * off switch, the sections and single lines the user deleted on "What the
 * assistant knows about me", and (later) the stored narrative. The facts
 * themselves are rebuilt from the user's own data, so they are not stored.
 * One row per user; a missing row means defaults (on, nothing hidden).
 */
const SQL = `
    CREATE TABLE user_assistant_dossier (
        user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        disabled boolean NOT NULL DEFAULT false,
        hidden jsonb NOT NULL DEFAULT '{"sections":[],"items":[]}'::jsonb,
        narrative text,
        narrative_built_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
    );
`;

export const migration_16_478_0: Migration = {
    version: '16.478.0',
    name: 'user_assistant_dossier',
    description: 'Per-user assistant knowledge settings: off switch, deleted sections and lines.',
    checksum: generateMigrationChecksum(SQL),
    async up(sql): Promise<void> {
        await sql.unsafe(`SET LOCAL lock_timeout = '5s';\n${SQL}`);
    },
};

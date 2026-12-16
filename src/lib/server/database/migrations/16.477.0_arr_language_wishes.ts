// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { generateMigrationChecksum, type Migration } from '../migration-system';

/**
 * One language wish per requested title (admin *arr tools). Seerr has no field
 * for the audio or subtitle language a request wants, so Lumastra keeps it here,
 * keyed by (media_type, tmdb_id): one wish per title. Language lists hold
 * lowercase ISO 639-1 codes; audio holds at most one language and may be the token 'original'. An empty list
 * means "use the server default" for that axis.
 *
 * admin_set marks a wish an admin wrote: from then on only an admin changes it.
 * requester_user_id owns the wish (NULL when an admin set it for a title nobody
 * requested); it cascades on account deletion. updated_by is only attribution
 * and is nulled when that account goes.
 */
const SQL = `
    CREATE TABLE arr_language_wishes (
        media_type text NOT NULL CHECK (media_type IN ('movie', 'tv')),
        tmdb_id integer NOT NULL CHECK (tmdb_id > 0),
        request_id integer,
        requester_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
        audio_languages jsonb NOT NULL DEFAULT '[]'::jsonb
            CHECK (jsonb_typeof(audio_languages) = 'array' AND jsonb_array_length(audio_languages) <= 1),
        subtitle_languages jsonb NOT NULL DEFAULT '[]'::jsonb
            CHECK (jsonb_typeof(subtitle_languages) = 'array'),
        admin_set boolean NOT NULL DEFAULT false,
        updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (media_type, tmdb_id)
    );
    CREATE INDEX idx_arr_language_wishes_requester
        ON arr_language_wishes (requester_user_id) WHERE requester_user_id IS NOT NULL;
    CREATE INDEX idx_arr_language_wishes_updated_by
        ON arr_language_wishes (updated_by) WHERE updated_by IS NOT NULL;
`;

export const migration_16_477_0: Migration = {
    version: '16.477.0',
    name: 'arr_language_wishes',
    description: 'Per-title audio and subtitle language wish for requests.',
    checksum: generateMigrationChecksum(SQL),
    async up(sql): Promise<void> {
        await sql.unsafe(`SET LOCAL lock_timeout = '5s';\n${SQL}`);
    },
};

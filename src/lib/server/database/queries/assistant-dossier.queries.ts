// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `user_assistant_dossier`: the part of the assistant's per-user knowledge that
 * cannot be recomputed (the off switch, the sections and lines the user deleted).
 * Every function takes the user id from the caller's session; there is no query
 * across users. A missing row means the defaults: on, nothing hidden.
 *
 * @module queries/assistant-dossier
 */

import type postgres from 'postgres';

/** Most single lines one user can delete; a bound on the row, not a product limit. */
export const MAX_HIDDEN_ITEMS = 1_000;

export interface DossierSettings {
    disabled: boolean;
    hiddenSections: string[];
    hiddenItems: string[];
    /** Epoch ms of the last change, 0 without a row: part of the dossier cache key. */
    version: number;
}

export const DEFAULT_DOSSIER_SETTINGS: DossierSettings = {
    disabled: false,
    hiddenSections: [],
    hiddenItems: [],
    version: 0,
};

interface Row {
    disabled: boolean;
    sections: unknown;
    items: unknown;
    version: string;
}

const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

export async function getDossierSettings(
    sql: postgres.Sql,
    userId: string,
): Promise<DossierSettings> {
    const rows = await sql<Row[]>`
        SELECT disabled,
               hidden->'sections' AS sections,
               hidden->'items' AS items,
               (extract(epoch FROM updated_at) * 1000)::bigint::text AS version
          FROM user_assistant_dossier
         WHERE user_id = ${userId}::uuid
    `;
    const row = rows[0];
    if (!row) return { ...DEFAULT_DOSSIER_SETTINGS };
    return {
        disabled: row.disabled === true,
        hiddenSections: strings(row.sections),
        hiddenItems: strings(row.items),
        version: Number(row.version),
    };
}

/** Switch the assistant's use of this knowledge off or on. Keeps the deleted lines. */
export async function setDossierDisabled(
    sql: postgres.Sql,
    userId: string,
    disabled: boolean,
): Promise<void> {
    await sql`
        INSERT INTO user_assistant_dossier (user_id, disabled)
        VALUES (${userId}::uuid, ${disabled})
        ON CONFLICT (user_id) DO UPDATE
           SET disabled = EXCLUDED.disabled, updated_at = now()
    `;
}

/** Delete a whole section from what the assistant reads. Idempotent. */
export async function hideDossierSection(
    sql: postgres.Sql,
    userId: string,
    section: string,
): Promise<void> {
    await sql`
        INSERT INTO user_assistant_dossier (user_id, hidden)
        VALUES (${userId}::uuid, jsonb_build_object(
            'sections', jsonb_build_array(${section}::text), 'items', '[]'::jsonb))
        ON CONFLICT (user_id) DO UPDATE
           SET hidden = jsonb_set(
                   user_assistant_dossier.hidden, '{sections}',
                   CASE WHEN jsonb_exists(user_assistant_dossier.hidden->'sections', ${section}::text)
                        THEN user_assistant_dossier.hidden->'sections'
                        ELSE user_assistant_dossier.hidden->'sections' || to_jsonb(${section}::text)
                   END),
               updated_at = now()
    `;
}

/**
 * Delete one line (by its stable key). Idempotent. Returns false when the list
 * is full (MAX_HIDDEN_ITEMS) and the key could not be added.
 */
export async function hideDossierItem(
    sql: postgres.Sql,
    userId: string,
    itemKey: string,
): Promise<boolean> {
    const rows = await sql<{ ok: boolean }[]>`
        INSERT INTO user_assistant_dossier (user_id, hidden)
        VALUES (${userId}::uuid, jsonb_build_object(
            'sections', '[]'::jsonb, 'items', jsonb_build_array(${itemKey}::text)))
        ON CONFLICT (user_id) DO UPDATE
           SET hidden = jsonb_set(
                   user_assistant_dossier.hidden, '{items}',
                   CASE WHEN jsonb_exists(user_assistant_dossier.hidden->'items', ${itemKey}::text)
                          OR jsonb_array_length(user_assistant_dossier.hidden->'items') >= ${MAX_HIDDEN_ITEMS}
                        THEN user_assistant_dossier.hidden->'items'
                        ELSE user_assistant_dossier.hidden->'items' || to_jsonb(${itemKey}::text)
                   END),
               updated_at = now()
        RETURNING jsonb_exists(hidden->'items', ${itemKey}::text) AS ok
    `;
    return rows[0]?.ok === true;
}

/** Bring back every deleted section and line. */
export async function restoreDossierHidden(sql: postgres.Sql, userId: string): Promise<void> {
    await sql`
        UPDATE user_assistant_dossier
           SET hidden = '{"sections":[],"items":[]}'::jsonb, updated_at = now()
         WHERE user_id = ${userId}::uuid
    `;
}

/** "Forget everything": the row goes (defaults apply again). */
export async function deleteDossierSettings(sql: postgres.Sql, userId: string): Promise<void> {
    await sql`DELETE FROM user_assistant_dossier WHERE user_id = ${userId}::uuid`;
}

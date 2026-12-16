// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import type postgres from 'postgres';

/** Stored media type: Seerr's vocabulary (`tv`, not `series`). */
export type WishMediaType = 'movie' | 'tv';

export interface LanguageWishKey {
    mediaType: WishMediaType;
    tmdbId: number;
}

export interface LanguageWish extends LanguageWishKey {
    /** Seerr request id when known. */
    requestId: number | null;
    /** The user who owns the wish; null when an admin set it for a title nobody requested. */
    requesterUserId: string | null;
    /** Lowercase ISO 639-1; may contain `original`. Empty = use the server default. */
    audio: string[];
    /** Lowercase ISO 639-1. Empty = use the server default. */
    subtitles: string[];
    /** An admin wrote this wish: only an admin changes or removes it. */
    adminSet: boolean;
    updatedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

interface Row {
    media_type: WishMediaType;
    tmdb_id: number;
    request_id: number | null;
    requester_user_id: string | null;
    audio_languages: unknown;
    subtitle_languages: unknown;
    admin_set: boolean;
    updated_by: string | null;
    created_at: Date;
    updated_at: Date;
}

const COLUMNS = `media_type, tmdb_id, request_id, requester_user_id, audio_languages,
    subtitle_languages, admin_set, updated_by, created_at, updated_at`;

function strings(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function toWish(row: Row): LanguageWish {
    return {
        mediaType: row.media_type,
        tmdbId: row.tmdb_id,
        requestId: row.request_id,
        requesterUserId: row.requester_user_id,
        audio: strings(row.audio_languages),
        subtitles: strings(row.subtitle_languages),
        adminSet: row.admin_set,
        updatedBy: row.updated_by,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
    };
}

export const wishMapKey = (key: LanguageWishKey): string => `${key.mediaType}:${key.tmdbId}`;

export interface AdminWishInput extends LanguageWishKey {
    audio: string[];
    subtitles: string[];
    /** Seerr request id. Omitted keeps the stored one. */
    requestId?: number | null;
    /**
     * Owner of a NEW row: the admin, when Seerr confirmed the request id is the admin's
     * own request. Never applied to an existing row. Without it a row the admin creates
     * has no owner (a title nobody requested through Lumastra).
     */
    ownerUserId?: string | null;
    /** The admin writing it. */
    updatedBy: string;
}

/**
 * An admin writes the title's wish. An existing owner stays; the wish is marked
 * admin_set, so the requester can no longer change it. Returns the row as it was
 * before, read under a row lock in the same transaction, for the audit trail.
 */
export async function upsertAdminLanguageWish(
    sql: postgres.Sql,
    input: AdminWishInput,
): Promise<{ wish: LanguageWish; before: LanguageWish | null }> {
    return sql.begin(async (tx) => {
        const prev = await tx<Row[]>`
            SELECT ${tx.unsafe(COLUMNS)} FROM arr_language_wishes
             WHERE media_type = ${input.mediaType} AND tmdb_id = ${input.tmdbId}
               FOR UPDATE
        `;
        const rows = await tx<Row[]>`
            INSERT INTO arr_language_wishes
                (media_type, tmdb_id, request_id, requester_user_id,
                 audio_languages, subtitle_languages, admin_set, updated_by)
            VALUES (${input.mediaType}, ${input.tmdbId}, ${input.requestId ?? null},
                    ${input.ownerUserId ?? null}::uuid,
                    ${tx.json(input.audio)}, ${tx.json(input.subtitles)}, true,
                    ${input.updatedBy}::uuid)
            ON CONFLICT (media_type, tmdb_id) DO UPDATE SET
                request_id = COALESCE(EXCLUDED.request_id, arr_language_wishes.request_id),
                audio_languages = EXCLUDED.audio_languages,
                subtitle_languages = EXCLUDED.subtitle_languages,
                admin_set = true,
                updated_by = EXCLUDED.updated_by,
                updated_at = now()
            RETURNING ${tx.unsafe(COLUMNS)}
        `;
        return { wish: toWish(rows[0]), before: prev[0] ? toWish(prev[0]) : null };
    });
}

export interface RequesterWishInput extends LanguageWishKey {
    audio: string[];
    subtitles: string[];
    requestId?: number | null;
    /** The requester: the only user who may ever write this row. */
    userId: string;
}

/**
 * A requester writes their own wish, authorised in this one statement (no
 * check-then-write gap): the row is created when none exists, and changed only
 * when it is already theirs and no admin has set it. Ownership never moves.
 * Returns null when the write was refused.
 */
export async function upsertRequesterLanguageWish(
    sql: postgres.Sql,
    input: RequesterWishInput,
): Promise<LanguageWish | null> {
    const rows = await sql<Row[]>`
        INSERT INTO arr_language_wishes
            (media_type, tmdb_id, request_id, requester_user_id,
             audio_languages, subtitle_languages, admin_set, updated_by)
        VALUES (${input.mediaType}, ${input.tmdbId}, ${input.requestId ?? null},
                ${input.userId}::uuid, ${sql.json(input.audio)}, ${sql.json(input.subtitles)},
                false, ${input.userId}::uuid)
        ON CONFLICT (media_type, tmdb_id) DO UPDATE SET
            request_id = COALESCE(EXCLUDED.request_id, arr_language_wishes.request_id),
            audio_languages = EXCLUDED.audio_languages,
            subtitle_languages = EXCLUDED.subtitle_languages,
            updated_by = EXCLUDED.updated_by,
            updated_at = now()
        WHERE arr_language_wishes.requester_user_id = EXCLUDED.requester_user_id
          AND NOT arr_language_wishes.admin_set
        RETURNING ${sql.unsafe(COLUMNS)}
    `;
    return rows[0] ? toWish(rows[0]) : null;
}

/** A requester changes a wish that is already theirs (never creates one). Null when refused. */
export async function updateRequesterLanguageWish(
    sql: postgres.Sql,
    input: RequesterWishInput,
): Promise<LanguageWish | null> {
    const rows = await sql<Row[]>`
        UPDATE arr_language_wishes SET
            audio_languages = ${sql.json(input.audio)},
            subtitle_languages = ${sql.json(input.subtitles)},
            updated_by = ${input.userId}::uuid,
            updated_at = now()
         WHERE media_type = ${input.mediaType} AND tmdb_id = ${input.tmdbId}
           AND requester_user_id = ${input.userId}::uuid AND NOT admin_set
        RETURNING ${sql.unsafe(COLUMNS)}
    `;
    return rows[0] ? toWish(rows[0]) : null;
}

/** The wish of one title, or null. */
export async function getLanguageWish(
    sql: postgres.Sql,
    key: LanguageWishKey,
): Promise<LanguageWish | null> {
    const rows = await sql<Row[]>`
        SELECT ${sql.unsafe(COLUMNS)} FROM arr_language_wishes
         WHERE media_type = ${key.mediaType} AND tmdb_id = ${key.tmdbId}
    `;
    return rows[0] ? toWish(rows[0]) : null;
}

/** Keys per query: bounds the size of the JSON parameter. */
const BATCH_CHUNK = 1000;

/**
 * The wishes of many titles, keyed by {@link wishMapKey}, in one query per 1000
 * titles. Titles without a wish are absent from the map. The keys travel as one
 * JSON value, so no array parameter (and no cold-pool array typing) is involved.
 */
export async function getLanguageWishes(
    sql: postgres.Sql,
    keys: readonly LanguageWishKey[],
): Promise<Map<string, LanguageWish>> {
    const out = new Map<string, LanguageWish>();
    const unique = [...new Map(keys.map((k) => [wishMapKey(k), k])).values()];
    for (let i = 0; i < unique.length; i += BATCH_CHUNK) {
        const chunk = unique
            .slice(i, i + BATCH_CHUNK)
            .map((k) => ({ media_type: k.mediaType, tmdb_id: k.tmdbId }));
        const rows = await sql<Row[]>`
            SELECT w.* FROM arr_language_wishes w
              JOIN jsonb_to_recordset(${sql.json(chunk)}::jsonb)
                   AS k(media_type text, tmdb_id int)
                ON k.media_type = w.media_type AND k.tmdb_id = w.tmdb_id
        `;
        for (const row of rows) {
            const wish = toWish(row);
            out.set(wishMapKey(wish), wish);
        }
    }
    return out;
}

/** Remove the title's wish (admin). Returns the removed row, or null when there was none. */
export async function removeLanguageWish(
    sql: postgres.Sql,
    key: LanguageWishKey,
): Promise<LanguageWish | null> {
    const rows = await sql<Row[]>`
        DELETE FROM arr_language_wishes
         WHERE media_type = ${key.mediaType} AND tmdb_id = ${key.tmdbId}
        RETURNING ${sql.unsafe(COLUMNS)}
    `;
    return rows[0] ? toWish(rows[0]) : null;
}

/** Remove the title's wish (admin). Returns whether a row was removed. */
export async function deleteLanguageWish(
    sql: postgres.Sql,
    key: LanguageWishKey,
): Promise<boolean> {
    return (await removeLanguageWish(sql, key)) !== null;
}

/** A requester removes their own wish, unless an admin set it. Returns whether a row was removed. */
export async function deleteOwnLanguageWish(
    sql: postgres.Sql,
    key: LanguageWishKey,
    userId: string,
): Promise<boolean> {
    const rows = await sql<{ tmdb_id: number }[]>`
        DELETE FROM arr_language_wishes
         WHERE media_type = ${key.mediaType} AND tmdb_id = ${key.tmdbId}
           AND requester_user_id = ${userId}::uuid AND NOT admin_set
        RETURNING tmdb_id
    `;
    return rows.length > 0;
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Availability Query Module
 *
 * Centralized availability logic. An item is "available" iff
 * `media_items.has_files = true`. The former Jellyfin-external-ID branch
 * (`OR EXISTS(SELECT 1 FROM external_ids WHERE provider='jellyfin')`) was
 * removed in the Jellyfin-decoupling refactor — do not re-add it. `has_files`
 * is the canonical signal, populated exclusively by the file-scanner plugin
 * and propagated up the media hierarchy on link/unlink/delete. It replaces
 * direct file-link checks, which miss series with files linked to episodes.
 *
 * ## Usage in queries
 *
 * ```typescript
 * import { isAvailableExpr } from './availability.queries.js';
 *
 * // Default — assumes media_items aliased as `mi`
 * const rows = await sql`SELECT mi.*, ${isAvailableExpr(sql)} AS is_available FROM media_items mi`;
 *
 * // Custom column — for queries using a different alias
 * const rows = await sql`SELECT ${isAvailableExpr(sql, sql`us.media_id`)} AS is_available FROM user_suggestions us`;
 * ```
 *
 * @module queries/availability
 */

import type postgres from 'postgres';
import { UUID_RE } from '$lib/utils/id-patterns.js';

// =========================================================================
// SQL FRAGMENT FUNCTIONS (preferred — type-safe, composable)
// =========================================================================

/**
 * Postgres.js fragment: boolean expression that is true when a media item is available.
 * Uses canonical `has_files` for both paths: a direct column check by default,
 * or a catalog lookup for a custom mediaIdCol (false for missing/null IDs).
 *
 * @param sql - postgres.js instance from the calling query
 * @param mediaIdCol - SQL fragment for the media item ID column (default: `mi.id`)
 */
export function isAvailableExpr(
    sql: postgres.Sql,
    mediaIdCol?: postgres.PendingQuery<postgres.Row[]> | ReturnType<postgres.Sql>,
): postgres.PendingQuery<postgres.Row[]> {
    if (!mediaIdCol) {
        // Default path: use has_files column (O(1) instead of EXISTS subquery)
        return sql`mi.has_files`;
    }
    // Capture the outer reference before introducing lookup aliases, so even
    // callers using the same alias names retain a correlated lookup.
    return sql`(
        SELECT EXISTS(
            SELECT 1 FROM media_items availability_item
            WHERE availability_item.id = availability_target.media_id
              AND availability_item.has_files = true
        )
        FROM (SELECT ${mediaIdCol} AS media_id) availability_target
    )`;
}

/**
 * Postgres.js fragment: negated availability (true when NOT available → can be requested).
 */
export function canRequestExpr(
    sql: postgres.Sql,
    mediaIdCol?: postgres.PendingQuery<postgres.Row[]> | ReturnType<postgres.Sql>,
): postgres.PendingQuery<postgres.Row[]> {
    return sql`NOT ${isAvailableExpr(sql, mediaIdCol)}`;
}

// =========================================================================
// STRING CONSTANTS (for sql.unsafe() in dynamic query builders)
// =========================================================================

/**
 * Boolean expression for WHERE clauses.
 * Assumes the outer query aliases media_items as `mi`.
 * Uses has_files column exclusively (O(1) column check).
 */
export const AVAILABILITY_EXISTS = 'mi.has_files';

/**
 * Two SELECT fields for availability data.
 * Requires the outer query to alias `media_items` as `mi`.
 * Returns: is_available (from has_files), can_request
 */
export const AVAILABILITY_SELECT_FIELDS = `mi.has_files AS is_available,
        NOT mi.has_files AS can_request`;

/**
 * Negated availability for sql.unsafe() contexts.
 * True when item is NOT available → can be requested.
 */
export const CAN_REQUEST_EXISTS = 'NOT mi.has_files';

/**
 * WHERE-clause-ready EXISTS expression.
 */
export const AVAILABILITY_FILTER = AVAILABILITY_EXISTS;

// =========================================================================
// INTERFACES
// =========================================================================

export interface AvailabilityResult {
    is_available: boolean;
}

// =========================================================================
// QUERY FUNCTIONS
// =========================================================================

/**
 * Check if a single media item is available (has_files = true).
 */
export async function isAvailable(sql: postgres.Sql, mediaId: string): Promise<boolean> {
    const rows = await sql<[{ available: boolean }]>`
        SELECT mi.has_files AS available
        FROM media_items mi
        WHERE mi.id = ${mediaId}
    `;
    return rows[0]?.available ?? false;
}

/**
 * Batch check availability for multiple media items.
 * Returns a Map from mediaId to boolean; missing IDs default to false.
 */
// RFC 4122 UUID shape — used to filter caller-supplied ids before the uuid[]
// cast. Without this, a single non-UUID slipping through (e.g. a TMDB id) trips
// "invalid input syntax for type uuid" and the whole batch 500s.

export async function batchGetAvailability(
    sql: postgres.Sql,
    mediaIds: string[],
): Promise<Map<string, boolean>> {
    const result = new Map<string, boolean>();
    if (mediaIds.length === 0) return result;

    // Filter to well-formed UUIDs. Non-matching ids are recorded as `false`
    // (consistent with the post-query loop's default), so callers get a stable
    // map shape regardless of input hygiene.
    const uuids = mediaIds.filter((id) => UUID_RE.test(id));
    if (uuids.length === 0) {
        for (const id of mediaIds) result.set(id, false);
        return result;
    }

    const rows = await sql<Array<{ id: string }>>`
        SELECT id FROM media_items
        WHERE id = ANY(${uuids}::uuid[])
          AND has_files
    `;

    const available = new Set(rows.map((r) => r.id));
    for (const id of mediaIds) {
        result.set(id, available.has(id));
    }
    return result;
}

/**
 * Get availability details for a single media item.
 * Returns is_available (from has_files).
 */
export async function getAvailability(
    sql: postgres.Sql,
    mediaId: string,
): Promise<AvailabilityResult> {
    const rows = await sql<[AvailabilityResult]>`
        SELECT
            mi.has_files AS is_available
        FROM media_items mi
        WHERE mi.id = ${mediaId}
    `;
    return rows[0] ?? { is_available: false };
}

/** Key shape of {@link getOwnedTmdbKeys}; the request-search rule builds the same one. */
export function tmdbOwnedKey(tmdbId: string | number, mediaType: string): string {
    return `${tmdbId}:${mediaType}`;
}

/**
 * Which of the given TMDB titles does the library already own with files?
 *
 * One round trip for the whole batch. Seerr ids are always TMDB ids, so this
 * matches `external_ids.provider = 'tmdb'` (not the configurable primary
 * provider) plus media type against active `media_items` rows with
 * `has_files = true`, and returns {@link tmdbOwnedKey} keys. Used only to HIDE
 * results, so it carries no per-user access boundary: it never reveals a title.
 */
export async function getOwnedTmdbKeys(
    sql: postgres.Sql,
    entries: ReadonlyArray<{ tmdbId: string | number; mediaType: string }>,
): Promise<Set<string>> {
    const owned = new Set<string>();
    if (entries.length === 0) return owned;

    const rows = await sql<Array<{ external_id: string; media_type: string }>>`
        SELECT DISTINCT tmdb_ext.external_id, mi.media_type
        FROM unnest(
            ${entries.map((e) => String(e.tmdbId))}::text[],
            ${entries.map((e) => e.mediaType)}::text[]
        ) AS wanted(external_id, media_type)
        JOIN external_ids tmdb_ext
          ON tmdb_ext.external_id = wanted.external_id
         AND tmdb_ext.provider = 'tmdb'
        JOIN media_items mi
          ON mi.id = tmdb_ext.media_id
         AND mi.media_type = tmdb_ext.media_type
         AND mi.media_type = wanted.media_type
        WHERE mi.status = 'active'
          AND mi.has_files = true
    `;
    for (const row of rows) owned.add(tmdbOwnedKey(row.external_id, row.media_type));
    return owned;
}

/** Ids per round trip for {@link getPlayableByProviderId}. */
const PLAYABLE_LOOKUP_CHUNK = 5000;

/**
 * Which of the given provider ids does the library play, and how many episodes?
 *
 * Matches `external_ids.provider` (`tmdb`, `tvdb` or `imdb`) against active
 * `media_items` of that type; one round trip per chunk of 5000 ids. The map key
 * is the provider id as text; a key is present exactly when the title is
 * playable. Value = playable episodes (series only, 0 for a movie): active
 * episodes with `has_files`, specials (season 0) left out.
 *
 * A movie is playable when `has_files`. A series is playable when `has_files`
 * OR at least one playable episode exists, so a stale series flag does not hide
 * a series whose episodes have files. `(provider, external_id, media_type)` is
 * unique, so one provider never yields two items for one id.
 *
 * Read-only drift report; no per-user boundary. Parent lookups use
 * `idx_media_items_parent_id`.
 */
export async function getPlayableByProviderId(
    sql: postgres.Sql,
    provider: 'tmdb' | 'tvdb' | 'imdb',
    mediaType: 'movie' | 'tv',
    ids: ReadonlyArray<number | string>,
): Promise<Map<string, number>> {
    const playable = new Map<string, number>();
    const unique = [...new Set(ids.map(String))];
    for (let i = 0; i < unique.length; i += PLAYABLE_LOOKUP_CHUNK) {
        const chunk = unique.slice(i, i + PLAYABLE_LOOKUP_CHUNK);
        const rows =
            mediaType === 'movie'
                ? await sql<Array<{ external_id: string; episode_files: number }>>`
                    SELECT ext.external_id, 0 AS episode_files
                    FROM unnest(${chunk}::text[]) AS wanted(external_id)
                    JOIN external_ids ext
                      ON ext.external_id = wanted.external_id
                     AND ext.provider = ${provider}
                     AND ext.media_type = 'movie'
                    JOIN media_items mi
                      ON mi.id = ext.media_id
                     AND mi.media_type = 'movie'
                    WHERE mi.status = 'active'
                      AND mi.has_files = true
                `
                : await sql<Array<{ external_id: string; episode_files: number }>>`
                    SELECT ext.external_id, ep.n::int AS episode_files
                    FROM unnest(${chunk}::text[]) AS wanted(external_id)
                    JOIN external_ids ext
                      ON ext.external_id = wanted.external_id
                     AND ext.provider = ${provider}
                     AND ext.media_type = 'tv'
                    JOIN media_items mi
                      ON mi.id = ext.media_id
                     AND mi.media_type = 'tv'
                    CROSS JOIN LATERAL (
                        SELECT count(*) AS n
                        FROM media_items season
                        JOIN media_items episode
                          ON episode.parent_id = season.id
                         AND episode.media_type = 'episode'
                         AND episode.status = 'active'
                         AND episode.has_files = true
                         AND episode.season_number IS DISTINCT FROM 0
                        WHERE season.parent_id = mi.id
                    ) ep
                    WHERE mi.status = 'active'
                      AND (mi.has_files = true OR ep.n > 0)
                `;
        for (const row of rows) {
            playable.set(
                row.external_id,
                Math.max(playable.get(row.external_id) ?? 0, Number(row.episode_files)),
            );
        }
    }
    return playable;
}

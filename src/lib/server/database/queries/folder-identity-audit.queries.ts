// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Reads for the folder identity audit (`services/folder-identity-audit.service.ts`):
 * library movies/series with files, the top folder of each of their files, and
 * the TMDB id each row holds. Read-only; every write goes through CatalogService
 * or MediaDeletionService.
 */

/* eslint-disable callback-safety/no-unscoped-media-items -- admin-only maintenance read over every library, never serves user browse results */
import type postgres from 'postgres';

export interface FolderIdentityAuditRow {
    id: string;
    title: string;
    /** 'movie' | 'tv' (the provider media type of the row's TMDB id too). */
    media_type: 'movie' | 'tv';
    /** The TMDB id the row holds for its own media type, if any. */
    tmdb_id: string | null;
    tmdb_source: string | null;
    /** Distinct top folders (first path component below the library root) with one sample file each. */
    folders: { top: string; file: string }[];
}

/**
 * Next batch of active library movies/series that have files, after `afterId`
 * (keyset order by id). A series' files hang off its episodes, so the folder
 * lookup walks the whole subtree. Files outside every library path, and files
 * flagged missing, contribute nothing.
 */
export async function listFolderIdentityAuditRows(
    sql: postgres.Sql,
    afterId: string | null,
    limit: number,
): Promise<FolderIdentityAuditRow[]> {
    return sql<FolderIdentityAuditRow[]>`
        WITH RECURSIVE items AS (
            SELECT mi.id, mi.title, mi.media_type
            FROM media_items mi
            WHERE mi.media_type IN ('movie', 'tv')
              AND mi.status = 'active'
              AND NOT mi.is_dismissed
              AND mi.has_files
              AND (${afterId}::uuid IS NULL OR mi.id > ${afterId}::uuid)
            ORDER BY mi.id
            LIMIT ${limit}
        ),
        tree AS (
            SELECT id AS root_id, id FROM items
            UNION ALL
            SELECT t.root_id, c.id
            FROM tree t
            JOIN media_items c ON c.parent_id = t.id
        ),
        tops AS (
            SELECT t.root_id,
                   split_part(substr(mf.file_path, length(lp.root) + 2), '/', 1) AS top,
                   min(mf.file_path) AS file
            FROM tree t
            JOIN media_file_items mfi ON mfi.media_item_id = t.id
            JOIN media_files mf ON mf.id = mfi.file_id AND NOT mf.is_missing
            JOIN LATERAL (
                SELECT rtrim(p.path, '/') AS root
                FROM library_paths p
                WHERE starts_with(mf.file_path, rtrim(p.path, '/') || '/')
                ORDER BY length(p.path) DESC
                LIMIT 1
            ) lp ON true
            GROUP BY t.root_id, 2
        )
        SELECT i.id, i.title, i.media_type,
               tm.external_id AS tmdb_id,
               tm.source AS tmdb_source,
               COALESCE(
                   jsonb_agg(jsonb_build_object('top', tops.top, 'file', tops.file))
                       FILTER (WHERE tops.top IS NOT NULL AND tops.top <> ''),
                   '[]'::jsonb
               ) AS folders
        FROM items i
        LEFT JOIN tops ON tops.root_id = i.id
        LEFT JOIN external_ids tm
               ON tm.media_id = i.id AND tm.provider = 'tmdb' AND tm.media_type = i.media_type
        GROUP BY i.id, i.title, i.media_type, tm.external_id, tm.source
        ORDER BY i.id
    `;
}

export interface TmdbIdHolder {
    id: string;
    has_files: boolean;
    status: string;
    is_dismissed: boolean;
}

/** The one row holding a TMDB id for a media type (the unique key allows one). */
export async function findTmdbIdHolder(
    sql: postgres.Sql,
    tmdbId: string,
    mediaType: 'movie' | 'tv',
): Promise<TmdbIdHolder | null> {
    const rows = await sql<TmdbIdHolder[]>`
        SELECT mi.id, mi.has_files, mi.status, mi.is_dismissed
        FROM external_ids e
        JOIN media_items mi ON mi.id = e.media_id
        WHERE e.provider = 'tmdb' AND e.external_id = ${tmdbId} AND e.media_type = ${mediaType}
        LIMIT 1
    `;
    return rows[0] ?? null;
}

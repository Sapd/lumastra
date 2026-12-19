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
    /** What the last audit saw for this row (`sig`) and when; null before the first. */
    audit_marker: { sig: string; at: string } | null;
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
            SELECT mi.id, mi.title, mi.media_type, mi.processing_state -> 'folderIdAudit' AS audit_marker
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
        SELECT i.id, i.title, i.media_type, i.audit_marker,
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
        GROUP BY i.id, i.title, i.media_type, i.audit_marker, tm.external_id, tm.source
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

/**
 * Remember what the audit saw for a row (tags, held TMDB id and source), so an
 * unchanged row is not asked about again until the marker is old. This is also
 * what makes a run that hit its budget resume where it stopped.
 */
export async function markFolderIdentityChecked(
    sql: postgres.Sql,
    mediaId: string,
    sig: string,
): Promise<void> {
    await sql`
        UPDATE media_items
           SET processing_state = processing_state
               || jsonb_build_object('folderIdAudit', jsonb_build_object('sig', ${sig}::text, 'at', now()))
         WHERE id = ${mediaId}
    `;
}

export interface MergeLockState {
    keep: { media_type: string; status: string; is_dismissed: boolean; has_files: boolean } | null;
    twin: { media_type: string; has_files: boolean } | null;
    /** The keeper's TMDB id row as it is now, under lock. */
    keepTmdb: { external_id: string; source: string | null } | null;
    /** Whether the twin still holds the target TMDB id. */
    twinHoldsTarget: boolean;
}

/**
 * Lock the pair (in id order, after the same advisory key the merge itself takes)
 * and the keeper's TMDB id row, and read what the merge decision rests on. Must
 * run inside the merge transaction.
 */
export async function lockPairForIdentityMerge(
    tx: postgres.Sql,
    keepId: string,
    twinId: string,
    mediaType: 'movie' | 'tv',
    target: string,
): Promise<MergeLockState> {
    await tx`
        SELECT pg_advisory_xact_lock(
            hashtextextended(LEAST(${keepId}, ${twinId}) || '|' || GREATEST(${keepId}, ${twinId}), 0)
        )
    `;
    const rows = await tx<
        {
            id: string;
            media_type: string;
            status: string;
            is_dismissed: boolean;
            has_files: boolean;
        }[]
    >`
        SELECT id, media_type, status, is_dismissed, has_files
        FROM media_items WHERE id IN (${keepId}, ${twinId}) ORDER BY id FOR UPDATE
    `;
    const [keepTmdb] = await tx<{ external_id: string; source: string | null }[]>`
        SELECT external_id, source FROM external_ids
        WHERE media_id = ${keepId} AND provider = 'tmdb' AND media_type = ${mediaType}
        FOR UPDATE
    `;
    const [held] = await tx<{ one: number }[]>`
        SELECT 1 AS one FROM external_ids
        WHERE media_id = ${twinId} AND provider = 'tmdb' AND media_type = ${mediaType}
          AND external_id = ${target}
        FOR UPDATE
    `;
    return {
        keep: rows.find((r) => r.id === keepId) ?? null,
        twin: rows.find((r) => r.id === twinId) ?? null,
        keepTmdb: keepTmdb ?? null,
        twinHoldsTarget: held !== undefined,
    };
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Queries behind the assistant's `similar_to`: neighbours of ONE library title.
 *
 * Both queries share the access boundary of `findRelevantMediaByVector`: the
 * caller's library groups and age limit, `has_files`, active titles only, and
 * the video types the caller asked for. Every query aliases `media_items` as
 * `mi`, which is what the boundary builders hardcode.
 *
 * @module queries/assistant-similar
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';
import { buildOverrideAwareMetadataLateralJoinFragment } from './builders/provider-metadata.builder.js';
import { isAvailableExpr, canRequestExpr } from './availability.queries.js';
import { getPrimaryExternalIdProvider } from '../../utils/provider-config.js';
import { EMBEDDING_SOURCE } from '../../utils/embedding-source.js';
import { buildLibraryAccessFilter } from './builders/library-access.builder.js';
import { buildAgeRatingFilter } from './builders/age-rating.builder.js';
import { deniesEverything } from './builders/media-access-boundary.js';
import type { MediaAccessBoundary } from './builders/media-access-boundary.js';
import {
    bestScoreExpr,
    ratingColumnsFragment,
    type AssistantMovieRow,
    type AssistantMovieSimilarityRow,
} from './assistant-rag.queries.js';

export interface StoredVectorNeighbours {
    /** False when the source has no stored library embedding (then `rows` is empty). */
    hasVector: boolean;
    /** Nearest first. */
    rows: AssistantMovieSimilarityRow[];
}

/** A candidate for the metadata path, with the labels it is ranked by. */
export interface MetadataCandidateRow extends AssistantMovieRow {
    genre_names: string[];
    tag_names: string[];
}

/**
 * Neighbours of a title's STORED vector: one statement, no embedding call. The
 * source's own row and everything that is not a `mediaTypes` row (its seasons
 * and episodes are `season`/`episode` rows) are excluded.
 *
 * `sourceMediaId` must come from an access-scoped lookup in the same request.
 * It only selects the query vector; nothing about the source is returned.
 */
export async function findNeighboursOfStoredVector(
    sql: postgres.Sql,
    params: {
        sourceMediaId: string;
        userId: UserId;
        access: MediaAccessBoundary;
        mediaTypes: string[];
        limit: number;
    },
): Promise<StoredVectorNeighbours> {
    const { sourceMediaId, userId, access, mediaTypes, limit } = params;
    if (deniesEverything(access)) return { hasVector: false, rows: [] };
    // The vector is loaded first and passed as a parameter. With the source
    // vector coming from a CTE or join, the planner cannot use it as a constant
    // in `ORDER BY me.embedding <=> ...`, so the HNSW index is not used.
    const [source] = await sql<{ vec: string }[]>`
        SELECT embedding::text AS vec FROM media_embeddings
        WHERE media_id = ${sourceMediaId}::uuid AND source = ${EMBEDDING_SOURCE.LIBRARY}
        LIMIT 1
    `;
    if (!source?.vec) return { hasVector: false, rows: [] };
    const vec = source.vec;
    const rows = await sql<AssistantMovieSimilarityRow[]>`
        SELECT
            mi.id AS media_id,
            primary_ext.external_id AS primary_ext_id,
            mi.title,
            pm.metadata->>'overview' AS overview,
            mi.media_type,
            pm.metadata->'genres' AS genres,
            ${ratingColumnsFragment(sql)},
            CAST(pm.metadata->>'runtime_minutes' AS INTEGER) AS runtime_minutes,
            CASE WHEN mi.year IS NOT NULL THEN (mi.year || '-01-01')::text ELSE NULL END AS release_date,
            pm.metadata->'actors' AS actors,
            pm.metadata->'directors' AS directors,
            ${isAvailableExpr(sql)} AS is_available,
            ${canRequestExpr(sql)} AS can_request,
            ur.rating AS user_rating,
            COALESCE((SELECT uws.is_watched FROM user_media_state uws WHERE uws.media_id = mi.id AND uws.user_id = ${userId}::uuid), false) AS watched,
            (me.embedding <=> ${vec}::vector) AS similarity
        FROM media_items mi
        JOIN media_embeddings me ON me.media_id = mi.id AND me.source = ${EMBEDDING_SOURCE.LIBRARY}
        JOIN external_ids primary_ext ON primary_ext.media_id = mi.id
            AND primary_ext.provider = ${getPrimaryExternalIdProvider()}
            AND primary_ext.is_primary = TRUE
        ${buildOverrideAwareMetadataLateralJoinFragment(sql)}
        LEFT JOIN user_ratings ur ON ur.media_id = mi.id AND ur.user_id = ${userId}::uuid
        WHERE mi.id <> ${sourceMediaId}::uuid
            AND mi.status = 'active'
            AND mi.has_files = true
            AND mi.media_type IN ${sql(mediaTypes)}
            ${buildLibraryAccessFilter(sql, access.library)}
            ${buildAgeRatingFilter(sql, access.age)}
        ORDER BY me.embedding <=> ${vec}::vector
        LIMIT ${limit}
    `;
    // The source has a vector; no rows means nothing else is visible.
    return { hasVector: true, rows };
}

/** One spelling per label, matching `normalizeTag` in the dossier. */
const NORMALISE_SQL = (sql: postgres.Sql, expr: postgres.PendingQuery<postgres.Row[]>) =>
    sql`btrim(regexp_replace(lower(${expr}), '[-_[:space:]]+', ' ', 'g'))`;

/**
 * Library titles that share at least one genre or tag with the source, with
 * their genre names and ALL tags (union over every provider row, since the rich
 * tag set sits on the mdblist row, not the chain-selected one). Ranking happens
 * in `rankByMetadataOverlap`; this only fetches, most-overlapping first, capped.
 *
 * `genres` are lower-cased names and `tags` normalised content tags of the source.
 */
export async function findMetadataCandidates(
    sql: postgres.Sql,
    params: {
        sourceMediaId: string;
        genres: string[];
        tags: string[];
        userId: UserId;
        access: MediaAccessBoundary;
        mediaTypes: string[];
        limit: number;
    },
): Promise<MetadataCandidateRow[]> {
    const { sourceMediaId, genres, tags, userId, access, mediaTypes, limit } = params;
    if (deniesEverything(access) || (genres.length === 0 && tags.length === 0)) return [];
    return sql<MetadataCandidateRow[]>`
        SELECT
            mi.id AS media_id,
            (SELECT ei.external_id FROM external_ids ei WHERE ei.media_id = mi.id AND ei.provider = ${getPrimaryExternalIdProvider()} AND ei.is_primary = TRUE LIMIT 1) AS primary_ext_id,
            mi.title,
            mi.media_type,
            pm.metadata->>'overview' AS overview,
            pm.metadata->'genres' AS genres,
            ${ratingColumnsFragment(sql)},
            CAST(pm.metadata->>'runtime_minutes' AS INTEGER) AS runtime_minutes,
            CASE WHEN mi.year IS NOT NULL THEN (mi.year || '-01-01')::text ELSE NULL END AS release_date,
            ${isAvailableExpr(sql)} AS is_available,
            ${canRequestExpr(sql)} AS can_request,
            ur.rating AS user_rating,
            COALESCE((SELECT uws.is_watched FROM user_media_state uws WHERE uws.media_id = mi.id AND uws.user_id = ${userId}::uuid), false) AS watched,
            lab.genre_names,
            lab.tag_names
        FROM media_items mi
        ${buildOverrideAwareMetadataLateralJoinFragment(sql)}
        LEFT JOIN user_ratings ur ON ur.media_id = mi.id AND ur.user_id = ${userId}::uuid
        CROSS JOIN LATERAL (
            SELECT
                COALESCE((
                    SELECT array_agg(DISTINCT ${NORMALISE_SQL(sql, sql`COALESCE(g->>'name', CASE WHEN jsonb_typeof(g) = 'string' THEN g #>> '{}' END)`)})
                    FROM provider_metadata pmg,
                        jsonb_array_elements(CASE WHEN jsonb_typeof(pmg.metadata->'genres') = 'array' THEN pmg.metadata->'genres' ELSE '[]'::jsonb END) AS g
                    WHERE pmg.media_id = mi.id
                      AND COALESCE(g->>'name', CASE WHEN jsonb_typeof(g) = 'string' THEN g #>> '{}' END) IS NOT NULL
                ), ARRAY[]::text[]) AS genre_names,
                COALESCE((
                    SELECT array_agg(DISTINCT ${NORMALISE_SQL(sql, sql`kw`)})
                    FROM provider_metadata pmk,
                        LATERAL (
                            SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(pmk.metadata->'mdblist_keywords') = 'array' THEN pmk.metadata->'mdblist_keywords' ELSE '[]'::jsonb END) AS kw
                            UNION ALL
                            SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(pmk.metadata->'keywords') = 'array' THEN pmk.metadata->'keywords' ELSE '[]'::jsonb END)
                        ) AS k
                    WHERE pmk.media_id = mi.id
                ), ARRAY[]::text[]) AS tag_names
        ) lab
        WHERE mi.id <> ${sourceMediaId}::uuid
            AND mi.status = 'active'
            AND mi.has_files = true
            AND mi.media_type IN ${sql(mediaTypes)}
            AND (lab.genre_names && ${genres}::text[] OR lab.tag_names && ${tags}::text[])
            ${buildLibraryAccessFilter(sql, access.library)}
            ${buildAgeRatingFilter(sql, access.age)}
        ORDER BY
            cardinality(ARRAY(SELECT unnest(lab.tag_names) INTERSECT SELECT unnest(${tags}::text[])))
                + cardinality(ARRAY(SELECT unnest(lab.genre_names) INTERSECT SELECT unnest(${genres}::text[]))) DESC,
            ${bestScoreExpr(sql)} DESC NULLS LAST,
            mi.title
        LIMIT ${limit}
    `;
}

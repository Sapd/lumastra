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
import { seenColumns } from './assistant-seen.fragment.js';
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
            ${seenColumns(sql, userId)},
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

/** A started-but-unfinished title with where the user stopped. */
export interface StartedNeighbourRow extends AssistantMovieSimilarityRow {
    /** Series: episodes with files / finished ones / the furthest episode touched. */
    episodes_total: number | null;
    episodes_done: number | null;
    last_season: number | null;
    last_episode: number | null;
    /** Movie: resume position and runtime, in seconds. */
    resume_seconds: number | null;
    runtime_seconds: number | null;
}

/** The source's stored library vector as text, or null when it was never embedded. */
export async function loadStoredVector(
    sql: postgres.Sql,
    sourceMediaId: string,
): Promise<string | null> {
    const [source] = await sql<{ vec: string }[]>`
        SELECT embedding::text AS vec FROM media_embeddings
        WHERE media_id = ${sourceMediaId}::uuid AND source = ${EMBEDDING_SOURCE.LIBRARY}
        LIMIT 1
    `;
    return source?.vec || null;
}

/**
 * The titles the user STARTED BUT DID NOT FINISH, nearest to `vec` first: a
 * series with a watched or part-watched episode and at least one episode left
 * (with files), a movie with a resume position that is not marked watched.
 * Same access boundary as `findNeighboursOfStoredVector`; the source is
 * excluded. `vec` is a pgvector literal (a stored vector or a query embedding).
 */
export async function findStartedNeighbours(
    sql: postgres.Sql,
    params: {
        sourceMediaId: string;
        vec: string;
        userId: UserId;
        access: MediaAccessBoundary;
        mediaTypes: string[];
        limit: number;
    },
): Promise<StartedNeighbourRow[]> {
    const { sourceMediaId, vec, userId, access, mediaTypes, limit } = params;
    if (deniesEverything(access)) return [];
    return sql<StartedNeighbourRow[]>`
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
            ${seenColumns(sql, userId)},
            prog.episodes_total,
            prog.episodes_done,
            prog.last_season,
            prog.last_episode,
            CASE WHEN mi.media_type = 'movie' THEN ums.resume_position_ms / 1000 END AS resume_seconds,
            mi.runtime_seconds,
            (me.embedding <=> ${vec}::vector) AS similarity
        FROM media_items mi
        JOIN media_embeddings me ON me.media_id = mi.id AND me.source = ${EMBEDDING_SOURCE.LIBRARY}
        JOIN external_ids primary_ext ON primary_ext.media_id = mi.id
            AND primary_ext.provider = ${getPrimaryExternalIdProvider()}
            AND primary_ext.is_primary = TRUE
        ${buildOverrideAwareMetadataLateralJoinFragment(sql)}
        LEFT JOIN user_ratings ur ON ur.media_id = mi.id AND ur.user_id = ${userId}::uuid
        LEFT JOIN user_media_state ums ON ums.media_id = mi.id AND ums.user_id = ${userId}::uuid
        LEFT JOIN LATERAL (
            SELECT
                count(*)::int AS episodes_total,
                (count(*) FILTER (WHERE st.is_watched = true))::int AS episodes_done,
                (count(*) FILTER (WHERE st.is_watched = true OR COALESCE(st.resume_position_ms, 0) > 0))::int AS touched,
                (array_agg(ep.season_number ORDER BY ep.season_number DESC, ep.episode_number DESC)
                    FILTER (WHERE st.is_watched = true OR COALESCE(st.resume_position_ms, 0) > 0))[1] AS last_season,
                (array_agg(ep.episode_number ORDER BY ep.season_number DESC, ep.episode_number DESC)
                    FILTER (WHERE st.is_watched = true OR COALESCE(st.resume_position_ms, 0) > 0))[1] AS last_episode
            -- eslint-disable-next-line callback-safety/no-unscoped-media-items -- the user's own progress through a series the outer query already admitted
            FROM media_items sse
            JOIN media_items ep ON ep.parent_id = sse.id AND ep.media_type = 'episode'
                AND ep.status = 'active' AND ep.has_files = true
            LEFT JOIN user_media_state st ON st.media_id = ep.id AND st.user_id = ${userId}::uuid
            WHERE sse.parent_id = mi.id AND sse.media_type = 'season'
        ) prog ON mi.media_type = 'tv'
        WHERE mi.id <> ${sourceMediaId}::uuid
            AND mi.status = 'active'
            AND mi.has_files = true
            AND mi.media_type IN ${sql(mediaTypes)}
            AND (
                (mi.media_type = 'tv' AND prog.touched > 0 AND prog.episodes_done < prog.episodes_total)
                OR (mi.media_type = 'movie' AND COALESCE(ums.resume_position_ms, 0) > 0
                    AND COALESCE(ums.is_watched, false) = false)
            )
            ${buildLibraryAccessFilter(sql, access.library)}
            ${buildAgeRatingFilter(sql, access.age)}
        ORDER BY me.embedding <=> ${vec}::vector
        LIMIT ${limit}
    `;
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
            ${seenColumns(sql, userId)},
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

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
import type postgres from 'postgres';

/**
 * One row per (title, what its playable units carry). A movie is one unit; a
 * series has one unit per active episode with a file (specials left out) plus
 * one unit for files linked straight to the series row. Units with an identical
 * probe picture are folded into one row with a count, so a 100-episode series
 * with one language layout costs one row.
 */
export interface LibraryLanguageGroup {
    titleId: string;
    mediaType: 'movie' | 'tv';
    title: string;
    year: number | null;
    tmdbId: number | null;
    tvdbId: number | null;
    /** Raw metadata value (any ISO flavour); null when unknown. */
    originalLanguage: string | null;
    /** EVERY non-missing file of the unit has been probed. */
    allProbed: boolean;
    /** Some counted audio stream exists (a probed file without any is suspicious). */
    anyAudioStream: boolean;
    /** Some counted audio stream carries no usable language tag (null, und, mul, ...). */
    anyUntaggedAudio: boolean;
    /** Some counted subtitle stream or sidecar carries no usable language tag. */
    anyUntaggedSubtitles: boolean;
    /** Raw (un-normalised) language tags of the counted, tagged audio streams. */
    audio: string[];
    /** Raw tags of counted, tagged embedded subtitle streams and sidecar files. */
    subtitles: string[];
    /** Units sharing this exact picture. */
    units: number;
    /** Up to 5 episode labels (S01E03) of this group; empty for movies / series-level files. */
    labels: string[];
}

/**
 * The whole library's language picture in ONE statement (no per-title queries).
 * Reads existing indexes only: idx_media_file_items_media_item_incl_file,
 * idx_media_streams_file, idx_ext_subtitles_file_id, idx_external_ids_provider_media,
 * idx_media_items_parent_id. No new index is needed.
 *
 * - Probed means `media_files.probed_at IS NOT NULL`. Embedded streams of an
 *   unprobed file are ignored; sidecar subtitles count either way.
 * - Counted tracks. Audio: not audio description (`is_visual_impaired`) and not a
 *   commentary (media_streams has no commentary disposition, so the stream title
 *   is matched on "commentary"/"kommentar"). Subtitles: not forced (embedded
 *   `is_forced`, sidecar `is_forced`); SDH counts as the language.
 * - Specials: an episode counts unless its season number (its own, else its
 *   season row's) is 0; a NULL number is a regular season.
 * - external_ids has a UNIQUE index on (media_id, provider, media_type), so the
 *   two joins below yield at most one row per title.
 * - A title without a TMDB id (tmdb_id null) cannot carry a language wish.
 */
export async function getLibraryLanguageGroups(
    sql: postgres.Sql,
): Promise<LibraryLanguageGroup[]> {
    // Admin-only library inventory: the report endpoint enforces auth.kind=admin.
    // eslint-disable-next-line callback-safety/no-unscoped-media-items
    const rows = await sql<
        {
            title_id: string;
            media_type: 'movie' | 'tv';
            title: string;
            year: number | null;
            tmdb_id: string | null;
            tvdb_id: string | null;
            original_language: string | null;
            all_probed: boolean;
            any_audio_stream: boolean;
            any_untagged_audio: boolean;
            any_untagged_subs: boolean;
            audio: string[];
            subtitles: string[];
            units: number;
            labels: string[] | null;
        }[]
    >`
        WITH units AS (
            SELECT mi.id AS title_id, mi.id AS unit_id, NULL::text AS label
            FROM media_items mi
            WHERE mi.media_type = 'movie' AND mi.status = 'active' AND mi.has_files = true
            UNION ALL
            SELECT series.id, episode.id,
                   CASE WHEN COALESCE(episode.season_number, season.season_number) IS NOT NULL
                         AND episode.episode_number IS NOT NULL
                        THEN 'S' || lpad(COALESCE(episode.season_number, season.season_number)::text, 2, '0')
                             || 'E' || lpad(episode.episode_number::text, 2, '0')
                   END
            FROM media_items series
            JOIN media_items season ON season.parent_id = series.id AND season.media_type = 'season'
            JOIN media_items episode
              ON episode.parent_id = season.id
             AND episode.media_type = 'episode'
             AND episode.status = 'active'
             AND episode.has_files = true
             AND COALESCE(episode.season_number, season.season_number) IS DISTINCT FROM 0
            WHERE series.media_type = 'tv' AND series.status = 'active'
            UNION ALL
            SELECT series.id, series.id, NULL::text
            FROM media_items series
            WHERE series.media_type = 'tv' AND series.status = 'active'
              AND EXISTS (SELECT 1 FROM media_file_items l WHERE l.media_item_id = series.id)
        ),
        file_facts AS (
            SELECT u.title_id, u.unit_id, u.label, f.id AS file_id,
                   (f.probed_at IS NOT NULL) AS probed
            FROM units u
            JOIN media_file_items l ON l.media_item_id = u.unit_id
            JOIN media_files f ON f.id = l.file_id AND f.is_missing = false
        ),
        tracks AS (
            SELECT ff.title_id, ff.unit_id, ff.label, ff.probed, t.kind, t.language, t.untagged
            FROM file_facts ff
            LEFT JOIN LATERAL (
                SELECT s.stream_type AS kind, s.language,
                       (s.language IS NULL OR lower(btrim(s.language)) IN ('', 'und', 'unk', 'mis', 'mul', 'zxx', 'xx')) AS untagged
                FROM media_streams s
                WHERE s.file_id = ff.file_id AND ff.probed
                  AND s.stream_type IN ('audio', 'subtitle')
                  AND CASE WHEN s.stream_type = 'audio'
                           THEN NOT (s.is_visual_impaired OR COALESCE(s.title, '') ~* 'commentary|kommentar')
                           ELSE NOT s.is_forced END
                UNION ALL
                SELECT 'subtitle', x.language,
                       (x.language IS NULL OR lower(btrim(x.language)) IN ('', 'und', 'unk', 'mis', 'mul', 'zxx', 'xx'))
                FROM external_subtitle_files x
                WHERE x.file_id = ff.file_id AND NOT x.is_forced
            ) t ON true
        ),
        per_unit AS (
            SELECT title_id, unit_id, min(label) AS label,
                   bool_and(probed) AS all_probed,
                   COALESCE(bool_or(kind = 'audio'), false) AS any_audio_stream,
                   COALESCE(bool_or(kind = 'audio' AND untagged), false) AS any_untagged_audio,
                   COALESCE(bool_or(kind = 'subtitle' AND untagged), false) AS any_untagged_subs,
                   COALESCE(array_agg(DISTINCT language ORDER BY language)
                            FILTER (WHERE kind = 'audio' AND NOT untagged), '{}'::text[]) AS audio,
                   COALESCE(array_agg(DISTINCT language ORDER BY language)
                            FILTER (WHERE kind = 'subtitle' AND NOT untagged), '{}'::text[]) AS subtitles
            FROM tracks
            GROUP BY title_id, unit_id
        ),
        grouped AS (
            SELECT title_id, all_probed, any_audio_stream, any_untagged_audio, any_untagged_subs,
                   audio, subtitles, count(*)::int AS units,
                   (array_agg(label ORDER BY label) FILTER (WHERE label IS NOT NULL))[1:5] AS labels
            FROM per_unit
            GROUP BY title_id, all_probed, any_audio_stream, any_untagged_audio, any_untagged_subs,
                     audio, subtitles
        )
        SELECT g.title_id, t.media_type, t.title, t.year,
               tmdb.external_id AS tmdb_id, tvdb.external_id AS tvdb_id,
               orig.original_language, g.all_probed, g.any_audio_stream, g.any_untagged_audio,
               g.any_untagged_subs, g.audio, g.subtitles, g.units, g.labels
        FROM grouped g
        JOIN media_items t ON t.id = g.title_id
        LEFT JOIN external_ids tmdb
          ON tmdb.media_id = t.id AND tmdb.provider = 'tmdb' AND tmdb.media_type = t.media_type
        LEFT JOIN external_ids tvdb
          ON tvdb.media_id = t.id AND tvdb.provider = 'tvdb' AND tvdb.media_type = t.media_type
        LEFT JOIN LATERAL (
            SELECT NULLIF(pm.metadata->>'original_language', '') AS original_language
            FROM provider_metadata pm
            WHERE pm.media_id = t.id AND NULLIF(pm.metadata->>'original_language', '') IS NOT NULL
            ORDER BY CASE pm.provider WHEN 'aggregated' THEN 0 WHEN 'tmdb' THEN 1 ELSE 2 END
            LIMIT 1
        ) orig ON true
    `;
    return rows.map((r) => ({
        titleId: r.title_id,
        mediaType: r.media_type,
        title: r.title,
        year: r.year,
        tmdbId: r.tmdb_id && /^\d+$/.test(r.tmdb_id) ? Number(r.tmdb_id) : null,
        tvdbId: r.tvdb_id && /^\d+$/.test(r.tvdb_id) ? Number(r.tvdb_id) : null,
        originalLanguage: r.original_language,
        allProbed: r.all_probed,
        anyAudioStream: r.any_audio_stream,
        anyUntaggedAudio: r.any_untagged_audio,
        anyUntaggedSubtitles: r.any_untagged_subs,
        audio: r.audio,
        subtitles: r.subtitles,
        units: r.units,
        labels: r.labels ?? [],
    }));
}

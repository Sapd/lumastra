// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Episodes as the assistant carries them: a pseudo `AssistantMovieRow` that
 * describes the episode's SERIES (so the card opens the series and shows its
 * poster) and holds the episode in `row.episode` (so the card plays THAT
 * episode, and `play` can address it).
 *
 * The ref of an episode is `episode:<uuid>`. It is unguessable and carries no
 * access by itself: `show_cards` honours it only when a tool returned the row in
 * this request, and `play` re-checks access in the database.
 *
 * @module server/assistant/assistant-tools/episode-row
 */

import type { AssistantEpisodeRow } from '../../database/queries/episode-search.queries.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import { untrustedInline } from './untrusted-text.js';

/** Longest episode overview handed to the model. */
export const EPISODE_OVERVIEW_MAX_CHARS = 200;

export function episodeRef(episodeId: string): string {
    return `episode:${episodeId}`;
}

function isoDate(value: string | Date | null): string | null {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

/** The card/play row of one episode search hit. */
export function toEpisodeRow(ep: AssistantEpisodeRow): AssistantMovieRow {
    const premiereDate = isoDate(ep.premiereDate);
    const runtimeMinutes =
        ep.runtimeSeconds != null && ep.runtimeSeconds > 0
            ? Math.round(ep.runtimeSeconds / 60)
            : null;
    return {
        media_id: ep.seriesId,
        media_type: 'tv',
        title: ep.seriesTitle,
        // The series' provider id is not needed: `externalIds.internal` opens the series.
        primary_ext_id: '',
        is_available: true,
        can_request: false,
        overview: ep.overview,
        runtime_minutes: runtimeMinutes,
        release_date: premiereDate,
        watched: Boolean(ep.watched),
        episode: {
            id: ep.id,
            seasonNumber: Number(ep.seasonNumber),
            episodeNumber: Number(ep.episodeNumber),
            title: ep.title,
            overview: ep.overview,
            runtimeMinutes,
            premiereDate,
        },
    };
}

/** "S03E05" */
export function episodeCode(seasonNumber: number, episodeNumber: number): string {
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `S${pad(seasonNumber)}E${pad(episodeNumber)}`;
}

/** The card title: "Series S03E05: Episode title". */
export function episodeCardTitle(row: AssistantMovieRow): string {
    const ep = row.episode;
    if (!ep) return row.title;
    return `${row.title} ${episodeCode(ep.seasonNumber, ep.episodeNumber)}: ${ep.title}`;
}

/** What the model reads about one episode. Every library text is one bounded line. */
export function episodeForModel(
    row: AssistantMovieRow,
    matchedQueries: string[],
): Record<string, unknown> {
    const ep = row.episode!;
    const overview = ep.overview ? untrustedInline(ep.overview, EPISODE_OVERVIEW_MAX_CHARS) : '';
    return {
        ref: episodeRef(ep.id),
        series: untrustedInline(row.title, 120),
        season: ep.seasonNumber,
        episode: ep.episodeNumber,
        title: untrustedInline(ep.title, 120),
        ...(overview ? { overview } : {}),
        watched: Boolean(row.watched),
        ...(ep.premiereDate ? { aired: ep.premiereDate } : {}),
        ...(matchedQueries.length > 0 ? { matchedQueries } : {}),
    };
}

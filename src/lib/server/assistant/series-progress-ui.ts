// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a series' progress looks like on screen and to the model: the episode
 * card with its Play button, and the short JSON the `series_progress` tool
 * hands back.
 *
 * Shared by the tool and by the homepage chips that answer without a model,
 * so the card of "continue X" is the same one in both places. The card has the
 * shape of every assistant episode card: it describes the SERIES (so it opens
 * the series) and plays THAT episode through `/watch/<episodeId>`.
 *
 * @module server/assistant/series-progress-ui
 */

import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
import { AssistantUiBlockSchema, type AssistantUiBlock } from '$lib/schemas/assistant-ui.js';
import type {
    SeriesNextAiring,
    SeriesProgress,
} from '$lib/server/database/queries/series-progress.queries.js';
import { episodeCode, episodeRef } from './assistant-tools/episode-row.js';
import { untrustedInline } from './assistant-tools/untrusted-text.js';

const SERIES_TITLE_MAX = 120;
const EPISODE_TITLE_MAX = 120;

/** "S5E10", the short form a chip and a sentence use. */
export function shortEpisodeCode(seasonNumber: number, episodeNumber: number): string {
    return `S${seasonNumber}E${episodeNumber}`;
}

interface CardEpisode {
    /** Null for an announced episode that is not in the catalog. */
    id: string | null;
    seasonNumber: number | null;
    episodeNumber: number | null;
    title: string | null;
    runtimeSeconds?: number | null;
    /** Where the user stopped, when part-way through. */
    resumeSeconds?: number | null;
    /** `YYYY-MM-DD` */
    releaseDate?: string | null;
    /** The file is in the library, so the card can play it. */
    available: boolean;
}

/** The episode card; Play only when the episode can be played now. */
export function buildEpisodeCard(
    seriesId: string,
    seriesTitle: string,
    episode: CardEpisode,
): RecommendedMovie {
    const series = untrustedInline(seriesTitle, SERIES_TITLE_MAX);
    const code =
        episode.seasonNumber !== null && episode.episodeNumber !== null
            ? ` ${episodeCode(episode.seasonNumber, episode.episodeNumber)}`
            : '';
    const name = episode.title ? `: ${untrustedInline(episode.title, EPISODE_TITLE_MAX)}` : '';
    const playable = episode.available && episode.id !== null;
    return {
        externalIds: { internal: seriesId },
        title: `${series}${code}${name}`,
        mediaType: 'series',
        overview: '',
        genres: [],
        ...(episode.runtimeSeconds && episode.runtimeSeconds > 0
            ? { runtimeMinutes: Math.round(episode.runtimeSeconds / 60) }
            : {}),
        ...(episode.releaseDate ? { releaseDate: episode.releaseDate } : {}),
        isAvailable: playable,
        canRequest: false,
        actionUrl: playable ? `/watch/${episode.id}` : '',
        actionType: playable ? 'watch' : 'unavailable',
        ...(playable && episode.id !== null && episode.seasonNumber !== null
            ? {
                  episode: {
                      id: episode.id,
                      seriesTitle: series,
                      seasonNumber: episode.seasonNumber,
                      episodeNumber: episode.episodeNumber ?? 0,
                      ...(episode.title
                          ? { title: untrustedInline(episode.title, EPISODE_TITLE_MAX) }
                          : {}),
                      ...(episode.runtimeSeconds && episode.runtimeSeconds > 0
                          ? { runtimeSeconds: Math.round(episode.runtimeSeconds) }
                          : {}),
                      ...(episode.resumeSeconds && episode.resumeSeconds > 0
                          ? { resumeSeconds: Math.round(episode.resumeSeconds) }
                          : {}),
                  },
              }
            : {}),
    };
}

/** The airing episode as a card (Play only when it is already available). */
export function buildAiringCard(
    seriesId: string,
    seriesTitle: string,
    airing: SeriesNextAiring,
): RecommendedMovie {
    return buildEpisodeCard(seriesId, seriesTitle, {
        id: airing.episodeId,
        seasonNumber: airing.seasonNumber,
        episodeNumber: airing.episodeNumber,
        title: airing.title,
        releaseDate: airing.date,
        available: airing.available,
    });
}

/** One validated cards block, or null when the block does not pass the schema. */
export function cardsBlock(card: RecommendedMovie): AssistantUiBlock | null {
    const parsed = AssistantUiBlockSchema.safeParse({
        type: 'cards',
        layout: 'list',
        items: [card],
    });
    return parsed.success ? parsed.data : null;
}

/**
 * The "Continue S1 E4 · Title" button for the episode the user watches next.
 * Built only from a resolved progress (an access-scoped read), never from model
 * text. Null when there is no next episode to play.
 */
export function continueBlock(progress: SeriesProgress): AssistantUiBlock | null {
    const next = progress.next;
    if (!next) return null;
    const title = untrustedInline(next.title, EPISODE_TITLE_MAX);
    const left =
        next.resumePositionSeconds !== null && next.runtimeSeconds
            ? Math.round((next.runtimeSeconds - next.resumePositionSeconds) / 60)
            : 0;
    const parsed = AssistantUiBlockSchema.safeParse({
        type: 'client_action',
        action: 'play',
        href: `/watch/${next.id}`,
        title: untrustedInline(progress.seriesTitle, SERIES_TITLE_MAX),
        auto: false,
        continue: {
            seriesId: progress.seriesId,
            code: `S${next.seasonNumber} E${next.episodeNumber}`,
            ...(title ? { episodeTitle: title } : {}),
            ...(left >= 1 ? { minutesLeft: left } : {}),
        },
    });
    return parsed.success ? parsed.data : null;
}

/**
 * The card for a series' progress: the next episode to watch; with nothing to
 * watch, the announced one. Null when there is neither.
 */
export function progressCard(progress: SeriesProgress): RecommendedMovie | null {
    if (progress.next) {
        const next = progress.next;
        return buildEpisodeCard(progress.seriesId, progress.seriesTitle, {
            id: next.id,
            seasonNumber: next.seasonNumber,
            episodeNumber: next.episodeNumber,
            title: next.title,
            runtimeSeconds: next.runtimeSeconds,
            resumeSeconds: next.resumePositionSeconds,
            releaseDate: next.premiereDate,
            available: true,
        });
    }
    if (progress.nextAiring) {
        return buildAiringCard(progress.seriesId, progress.seriesTitle, progress.nextAiring);
    }
    return null;
}

function episodeForModel(
    ep: { seasonNumber: number; episodeNumber: number; title: string },
    extra: Record<string, unknown> = {},
): Record<string, unknown> {
    return {
        season: ep.seasonNumber,
        episode: ep.episodeNumber,
        title: untrustedInline(ep.title, EPISODE_TITLE_MAX),
        ...extra,
    };
}

/** What the model reads: short JSON, no overviews. */
export function progressForModel(
    progress: SeriesProgress,
    hasCard: boolean,
    asked: { requested: { watched: boolean } | null; requestedMissing: boolean } = {
        requested: null,
        requestedMissing: false,
    },
): string {
    const { lastWatched, next, nextAiring } = progress;
    const note = [
        'Season 0 (specials) is not counted.',
        hasCard
            ? 'The app shows the card and Play button: answer in one or two plain sentences, never mention a card, button or link.'
            : 'No card is on screen.',
        'Say the next step in your own words in the answer language, never as a button label.',
        asked.requested
            ? `"next" is the episode the user ASKED for${asked.requested.watched ? ' (already watched: a rewatch)' : ''}. Give exactly that one, never refuse it or offer another. At most a few words on a skipped or watched state; do not say where the card is or how to start it.`
            : '',
        asked.requestedMissing
            ? 'The episode the user named is not in the library: say so, then give "next".'
            : '',
        progress.finished && !nextAiring
            ? 'The user has seen every available episode and none is announced.'
            : '',
        !progress.started ? 'The user has not watched any episode of this series yet.' : '',
        progress.started && !next && progress.episodesLeft > 0
            ? 'Episodes are left, but none can be offered as the next one to play: say so, name none.'
            : '',
    ]
        .filter(Boolean)
        .join(' ');
    return JSON.stringify({
        found: true,
        series: untrustedInline(progress.seriesTitle, SERIES_TITLE_MAX),
        started: progress.started,
        ...(lastWatched
            ? {
                  lastWatched: episodeForModel(lastWatched, {
                      ...(lastWatched.watchedAt ? { watchedAt: lastWatched.watchedAt } : {}),
                  }),
              }
            : {}),
        ...(asked.requested ? { requested: true } : {}),
        ...(next
            ? {
                  next: episodeForModel(next, {
                      ref: episodeRef(next.id),
                      ...(next.runtimeSeconds
                          ? { runtimeMinutes: Math.round(next.runtimeSeconds / 60) }
                          : {}),
                      ...(next.resumePositionSeconds !== null
                          ? { resumeMinutes: Math.round(next.resumePositionSeconds / 60) }
                          : {}),
                  }),
              }
            : {}),
        episodesLeft: progress.episodesLeft,
        finished: progress.finished,
        ...(nextAiring
            ? {
                  nextAiring: {
                      date: nextAiring.date,
                      ...(nextAiring.seasonNumber !== null
                          ? { season: nextAiring.seasonNumber }
                          : {}),
                      ...(nextAiring.episodeNumber !== null
                          ? { episode: nextAiring.episodeNumber }
                          : {}),
                      ...(nextAiring.title
                          ? { title: untrustedInline(nextAiring.title, EPISODE_TITLE_MAX) }
                          : {}),
                      ...(nextAiring.available ? { availableNow: true } : {}),
                  },
              }
            : {}),
        note,
    });
}

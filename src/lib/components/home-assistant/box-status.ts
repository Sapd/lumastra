// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The one status line under the box's question chips, for a bare title: where
 * the user stands in the series (or what they did with the movie), computed
 * from their own data, no model. The subject is the same top result the chips
 * ask about; the data comes from endpoints that already gate on library and
 * age access (a title the user may not see answers 404 and gets no line).
 */

import * as contentApi from '$lib/api/content';
import type { SearchResultItem } from '$lib/api/content';
import { getLocale } from '$lib/paraglide/runtime.js';
import * as m from '$lib/paraglide/messages.js';
import { formatDurationHoursMinutes } from '$lib/utils/time-formatting';
import { hasTitleMatch, isMissingFromLibrary, shouldAutoAsk } from './box-search';

/** What the line says and what clicking it does. */
export interface TitleStatus {
    readonly text: string;
    /** `ask`: the chip's question for a series; `open`: the title itself. */
    readonly action: 'ask' | 'open';
}

/** A resume point under a minute is not worth naming. */
const MIN_RESUME_MS = 60_000;

/**
 * The movie or series the line is about: only for a bare title (the cases in
 * which the quick answer stays off because the results already show it), the
 * top movie or series of the list, and only a library title.
 */
export function statusSubject(
    text: string,
    results: readonly SearchResultItem[] | null,
): SearchResultItem | null {
    if (!results) return null;
    const query = text.trim();
    if (shouldAutoAsk(query, results) || !hasTitleMatch(query, results)) return null;
    // The same top result as the chips (instantQuestions).
    const top = results.find(
        (item) => item.type === 'movie' || item.type === 'series' || item.type === 'tvchannel',
    );
    if (!top || (top.type !== 'movie' && top.type !== 'series')) return null;
    if (isMissingFromLibrary(top) || !top.catalogId) return null;
    return top;
}

function clock(ms: number): string {
    const totalMinutes = Math.floor(ms / 60000);
    const hours = Math.floor(totalMinutes / 60);
    if (hours === 0) return formatDurationHoursMinutes(Math.floor(ms / 1000));
    return `${hours}:${String(totalMinutes % 60).padStart(2, '0')}`;
}

function count(n: number, one: () => string, many: (args: { count: number }) => string): string {
    return n === 1 ? one() : many({ count: n });
}

const join = (parts: readonly string[]): string => parts.join(' · ');

async function seriesStatus(
    item: SearchResultItem,
    signal: AbortSignal,
): Promise<TitleStatus | null> {
    const id = item.catalogId!;
    const [marker, progress] = await Promise.all([
        contentApi.getSeriesWatchMarker(id, { signal }),
        contentApi.getSeriesProgressSummary(id, { signal }),
    ]);
    if (signal.aborted || marker.error || !marker.data) return null;
    const totals = progress.data && progress.data.totalEpisodes > 0 ? progress.data : null;
    const episode = marker.data.episode;
    const action = 'ask' as const;
    switch (marker.data.state) {
        case 'in_progress':
        case 'next': {
            if (!episode) return null;
            const parts: string[] = [
                m.home_status_at({ season: episode.seasonNumber, episode: episode.episodeNumber }),
            ];
            if (totals && totals.totalEpisodes > totals.watchedEpisodes) {
                parts.push(
                    count(
                        totals.totalEpisodes - totals.watchedEpisodes,
                        m.home_status_left_one,
                        m.home_status_left,
                    ),
                );
            }
            return { text: join(parts), action };
        }
        case 'finished':
            return { text: m.home_status_finished(), action };
        case 'not_started': {
            const parts: string[] = [m.home_status_not_started()];
            if (totals) {
                const sizes: string[] = [];
                if (totals.totalSeasons && totals.totalSeasons > 0) {
                    sizes.push(
                        count(
                            totals.totalSeasons,
                            m.home_status_seasons_one,
                            m.home_status_seasons,
                        ),
                    );
                }
                sizes.push(
                    count(totals.totalEpisodes, m.home_status_episodes_one, m.home_status_episodes),
                );
                parts.push(sizes.join(', '));
            }
            return { text: join(parts), action };
        }
    }
}

async function movieStatus(
    item: SearchResultItem,
    signal: AbortSignal,
): Promise<TitleStatus | null> {
    const { data, error } = await contentApi.getMovieStatus(item.catalogId!, { signal });
    if (signal.aborted || error || !data) return null;
    const action = 'open' as const;
    const progress = data.progress;
    const duration = data.durationMs && data.durationMs > 0 ? data.durationMs : null;
    if (progress?.finished) {
        const when = progress.updatedAt ? new Date(progress.updatedAt) : null;
        if (when && !Number.isNaN(when.getTime())) {
            const date = new Intl.DateTimeFormat(getLocale(), {
                month: 'long',
                year: 'numeric',
            }).format(when);
            return { text: m.home_status_movie_watched({ date }), action };
        }
        return { text: m.home_status_movie_watched_plain(), action };
    }
    const position = progress?.positionMs ?? 0;
    if (duration && position >= MIN_RESUME_MS && position < duration) {
        return {
            text: m.home_status_movie_stopped({
                position: clock(position),
                total: clock(duration),
            }),
            action,
        };
    }
    if (duration) {
        return {
            text: m.home_status_movie_runtime({
                duration: formatDurationHoursMinutes(Math.floor(duration / 1000)),
            }),
            action,
        };
    }
    return null;
}

/**
 * The line for a subject, or null when nothing useful is known (no access, a
 * failed request, an empty answer). Aborting the signal drops the result.
 */
export async function loadTitleStatus(
    item: SearchResultItem,
    signal: AbortSignal,
): Promise<TitleStatus | null> {
    try {
        const status =
            item.type === 'series'
                ? await seriesStatus(item, signal)
                : await movieStatus(item, signal);
        return signal.aborted ? null : status;
    } catch {
        return null;
    }
}

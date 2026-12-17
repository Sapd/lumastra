// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Test support: a synthetic heavy user for the dossier tests. Invented titles.
 */
import { emptyDossierFacts, DOSSIER_LIMITS, type DossierFacts } from './facts.js';
import type { AssistantContextSize } from '../assistant-context-size.js';

export const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A heavy user: every section filled to its list limit. */
export function heavyFacts(size: AssistantContextSize): DossierFacts {
    const n = DOSSIER_LIMITS[size].titles;
    const titles = (prefix: string) =>
        Array.from({ length: n }, (_, i) => ({
            id: id(i),
            title: `${prefix} Harbour Number ${i}`,
        }));
    const facts = emptyDossierFacts(size);
    facts.preferences = {
        audioLanguage: 'de',
        subtitleLanguage: 'de',
        subtitlesEnabled: false,
        autoplayNext: true,
        preferOriginalAudio: false,
    };
    facts.habits = {
        sessions: 41,
        minutes: 3120,
        weekdayMinutes: [300, 120, 90, 60, 100, 540, 660],
        daypartSessions: { night: 1, morning: 9, afternoon: 6, evening: 25 },
        devices: [
            {
                label: 'Living Room TV',
                sessions: 30,
                minutes: 2700,
                daypart: 'evening',
                topWeekday: 6,
            },
            { label: 'Pixel Phone', sessions: 11, minutes: 420, daypart: 'morning', topWeekday: 2 },
            {
                label: 'Study Laptop',
                sessions: 3,
                minutes: 90,
                daypart: 'afternoon',
                topWeekday: 4,
            },
        ],
    };
    facts.likes = titles('Liked').map((t, i) => ({ ...t, mediaType: 'tv', rating: 10 - (i % 3) }));
    facts.dislikes = titles('Disliked').map((t) => ({ ...t, mediaType: 'movie', rating: 2 }));
    facts.openSeries = titles('Open').map((t, i) => ({
        ...t,
        lastEpisode: `S${1 + (i % 4)}E${3 + (i % 5)}`,
        lastWatchedDay: '2026-12-10',
        episodesLeft: i % 6,
        nextAirDay: i % 3 === 0 ? '2026-12-18' : null,
        nextAirEpisode: i % 3 === 0 ? 'S3E6' : null,
    }));
    facts.recentlyFinished = titles('Finished').map((t, i) => ({
        ...t,
        day: `2026-12-${String(10 - (i % 9)).padStart(2, '0')}`,
    }));
    facts.dropped = titles('Dropped').map((t) => ({
        ...t,
        lastEpisode: 'S2E4',
        lastWatchedDay: '2026-04-02',
        episodesWatched: 9,
        rating: null,
    }));
    facts.rewatches = titles('Rewatched').map((t) => ({ ...t, mediaType: 'tv', times: 3 }));
    facts.movies = titles('Movie')
        .slice(0, 10)
        .map((t, i) => ({
            ...t,
            day: '2026-12-01',
            rating: i % 2 ? 8 : null,
            finished: i % 3 !== 0,
        }));
    facts.typicalMovieMinutes = 104;
    facts.watchlist = titles('Wanted').map((t) => ({ ...t, mediaType: 'movie' }));
    facts.watchlistTotal = n + 7;
    facts.favourites = titles('Favourite').map((t) => ({ ...t, mediaType: 'tv' }));
    facts.mutedSeries = titles('Muted');
    facts.followedSeries = titles('Followed');
    facts.hiddenFromContinueWatching = titles('Hidden');
    facts.music = {
        artists: Array.from({ length: DOSSIER_LIMITS[size].short }, (_, i) => ({
            id: id(i),
            name: `Neon Harbor ${i}`,
            plays: 40 - i,
            skips: i,
            activeDays: 20 - i,
        })),
        plays: 312,
        skips: 41,
    };
    facts.liveTv = Array.from({ length: DOSSIER_LIMITS[size].short }, (_, i) => ({
        id: id(i),
        name: `Orb Sport ${i}`,
        views: 12 - i,
        topSlot: { weekday: 6, hour: 15 },
    }));
    return facts;
}

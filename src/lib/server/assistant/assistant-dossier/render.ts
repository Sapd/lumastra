// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Turns dossier facts into the text the model reads. Deterministic: the same
 * facts give the same bytes (stable orders come from the facts, nothing here
 * reads the clock, dates are days, never times), so a provider's prompt cache
 * keeps hitting while the dossier is cached.
 *
 * Titles come from library files, NFOs and providers, so each goes through
 * `untrustedInline` (one bounded line) and the whole block through
 * `fenceUntrusted('taste_data', …)`, which neutralises a title that contains the
 * closing tag. Every section has a hard character cap; a list that does not fit
 * says how many titles it left out.
 *
 * Compact shows only the sections marked [C]; large shows everything.
 *
 * @module server/assistant/assistant-dossier/render
 */

import { fenceUntrusted, untrustedInline } from '../assistant-tools/untrusted-text.js';
import type { AssistantContextSize } from '../assistant-context-size.js';
import {
    DISLIKE_MAX_RATING,
    DOSSIER_LIMITS,
    DOSSIER_WINDOW_DAYS,
    LIKE_MIN_RATING,
    type Daypart,
    type DossierFacts,
    type DossierRated,
    type RecentPlay,
} from './facts.js';

/** Characters of the whole block, fence excluded (~4 chars per token). */
export const DOSSIER_TOTAL_CHARS: Readonly<Record<AssistantContextSize, number>> = {
    compact: 2_400, // ~600 tokens
    large: 22_000, // ~5.5k tokens
};

interface SectionCaps {
    profile: number;
    likes: number;
    open: number;
    recent: number;
    music: number;
    live: number;
    /** Every section only the large form has. */
    other: number;
}

// Compact: the six [C] caps add up to the total, so the heaviest user lands at
// the total and nothing is dropped; `assistant-token-budget.test.ts` holds the
// +300 token limit against today's compact taste blocks.
const SECTION_CHARS: Readonly<Record<AssistantContextSize, SectionCaps>> = {
    compact: {
        profile: 550,
        likes: 400,
        open: 380,
        recent: 380,
        music: 380,
        live: 280,
        other: 500,
    },
    large: {
        profile: 2_000,
        likes: 3_000,
        open: 3_000,
        recent: 1_500,
        music: 3_000,
        live: 3_000,
        other: 3_000,
    },
};

const TITLE_CHARS = 80;
const NAME_CHARS = 60;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const DAYPARTS: readonly Daypart[] = ['morning', 'afternoon', 'evening', 'night'];
const MORE_RESERVE = 14;

export const DOSSIER_UNAVAILABLE =
    'DATA UNAVAILABLE: the history could not be read just now. Do not assume the user is new.';

export const DOSSIER_COLD_START = 'COLD START: no watch history, ratings or listening yet.';

const title = (value: string): string =>
    `"${untrustedInline(value, TITLE_CHARS).replaceAll('"', "'")}"`;
const name = (value: string): string => untrustedInline(value, NAME_CHARS);
const word = (value: string | null): string | null => {
    const text = value ? untrustedInline(value, 20) : '';
    return text || null;
};

function weekdayOf(day: string): string {
    const index = new Date(`${day}T00:00:00.000Z`).getUTCDay();
    return WEEKDAYS[index] ?? '';
}

/** Items joined while they fit; what does not fit becomes "(+N more)". */
function fit(items: readonly string[], separator: string, maxChars: number): string {
    let out = '';
    for (let i = 0; i < items.length; i++) {
        const next = out ? `${out}${separator}${items[i]}` : items[i];
        if (next.length > maxChars - MORE_RESERVE) {
            return `${out}${out ? separator : ''}(+${items.length - i} more)`;
        }
        out = next;
    }
    return out;
}

/** One `LABEL: body` line, cut at the cap as a last resort. */
function line(label: string, body: string, maxChars: number): string | null {
    if (!body) return null;
    const text = `${label}: ${body}`;
    return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

const percent = (part: number, whole: number): number =>
    whole > 0 ? Math.round((part / whole) * 100) : 0;

function ratedItems(items: readonly DossierRated[]): string[] {
    return items.map((r) => `${title(r.title)} ${r.rating}`);
}

function profileBody(facts: DossierFacts, cap: number): string {
    const parts: string[] = [];
    const prefs = facts.preferences;
    if (prefs) {
        const audio = word(prefs.audioLanguage);
        if (audio)
            parts.push(
                `audio ${audio}${prefs.preferOriginalAudio ? ' (prefers original audio)' : ''}`,
            );
        if (prefs.subtitlesEnabled !== null) {
            const sub = word(prefs.subtitleLanguage);
            parts.push(
                prefs.subtitlesEnabled ? `subtitles on${sub ? ` (${sub})` : ''}` : 'subtitles off',
            );
        }
        if (prefs.autoplayNext !== null) {
            parts.push(`autoplay next episode ${prefs.autoplayNext ? 'on' : 'off'}`);
        }
    }
    const habits = facts.habits;
    if (habits) {
        const hours = Math.round(habits.minutes / 60);
        parts.push(
            `last ${DOSSIER_WINDOW_DAYS} days: ${habits.sessions} sessions, ${hours} h watched`,
        );
        const days = habits.weekdayMinutes
            .map((minutes, index) => ({ minutes, index }))
            .filter((d) => d.minutes > 0)
            .sort((a, b) => b.minutes - a.minutes || a.index - b.index)
            .slice(0, 2)
            .map((d) => `${WEEKDAYS[d.index]} ${Math.round(d.minutes / 60)} h`);
        if (days.length > 0) parts.push(`longest on ${days.join(', ')}`);
        const total = DAYPARTS.reduce((sum, p) => sum + habits.daypartSessions[p], 0);
        const times = DAYPARTS.map((p) => ({ p, n: habits.daypartSessions[p] }))
            .filter((d) => d.n > 0)
            .sort((a, b) => b.n - a.n || DAYPARTS.indexOf(a.p) - DAYPARTS.indexOf(b.p))
            .slice(0, 2)
            .map((d) => `${d.p} ${percent(d.n, total)}%`);
        if (times.length > 0) parts.push(`time of day: ${times.join(', ')}`);
        const deviceLimit = facts.size === 'large' ? 4 : 2;
        const devices = habits.devices
            .slice(0, deviceLimit)
            .map(
                (d) =>
                    `${name(d.label)} ${d.sessions} sessions, mostly ${d.daypart}, most on ${WEEKDAYS[d.topWeekday]}`,
            );
        if (devices.length > 0) parts.push(`devices: ${devices.join('; ')}`);
    }
    return fit(parts, '; ', cap);
}

function likesBody(facts: DossierFacts, cap: number): string {
    const parts: string[] = [];
    if (facts.likes.length > 0) {
        parts.push(
            `rated ${LIKE_MIN_RATING}+: ${fit(ratedItems(facts.likes), ', ', Math.floor(cap * 0.7))}`,
        );
    }
    if (facts.dislikes.length > 0) {
        parts.push(
            `rated ${DISLIKE_MAX_RATING} or lower: ${fit(ratedItems(facts.dislikes), ', ', Math.floor(cap * 0.3))}`,
        );
    }
    return parts.join('. ');
}

function openSeriesBody(facts: DossierFacts, cap: number): string {
    const items = facts.openSeries.map((s) => {
        const details: string[] = [];
        if (s.episodesLeft !== null) details.push(`${s.episodesLeft} left`);
        if (s.nextAirDay) {
            details.push(
                `${s.nextAirEpisode ? `${s.nextAirEpisode} ` : 'next episode '}airs ${weekdayOf(s.nextAirDay)} ${s.nextAirDay}`,
            );
        }
        details.push(`last watched ${s.lastWatchedDay}`);
        return `${title(s.title)}${s.lastEpisode ? ` ${s.lastEpisode}` : ''} (${details.join('; ')})`;
    });
    return fit(items, ' / ', cap);
}

function droppedBody(facts: DossierFacts, cap: number): string {
    const items = facts.dropped.map((s) => {
        const details = [
            `last watched ${s.lastWatchedDay}`,
            `${s.episodesWatched} episodes seen`,
            s.rating !== null ? `rated ${s.rating}` : 'not rated',
        ];
        return `${title(s.title)}${s.lastEpisode ? ` stopped at ${s.lastEpisode}` : ''} (${details.join('; ')})`;
    });
    return fit(items, ' / ', cap);
}

function musicBody(facts: DossierFacts, cap: number): string {
    const music = facts.music;
    if (!music) return '';
    const parts: string[] = [];
    if (music.artists.length > 0) {
        const artists = music.artists.map(
            (a) => `${name(a.name)} (${a.plays} plays, ${a.activeDays} days)`,
        );
        parts.push(
            `top artists, last ${DOSSIER_WINDOW_DAYS} days: ${fit(artists, ', ', Math.floor(cap * 0.8))}`,
        );
    }
    const heard = music.plays + music.skips;
    if (heard > 0) parts.push(`skips ${percent(music.skips, heard)}% of ${heard} tracks`);
    return parts.join('; ');
}

function liveTvBody(facts: DossierFacts, cap: number): string {
    if (!facts.liveTv || facts.liveTv.length === 0) return '';
    const items = facts.liveTv.map((c) => {
        const slot = c.topSlot
            ? `, most often ${WEEKDAYS[c.topSlot.weekday]} ${String(c.topSlot.hour).padStart(2, '0')}:00`
            : '';
        return `${name(c.name)} (${c.views} views${slot})`;
    });
    return fit(items, '; ', cap);
}

/**
 * The dossier text for one user, fenced as `taste_data`. An empty dossier is
 * the cold-start line, so the model knows there is nothing to go on.
 */
export function renderDossier(facts: DossierFacts, size: AssistantContextSize): string {
    const caps = SECTION_CHARS[size];
    const extended = DOSSIER_LIMITS[size].extended;

    const lines: Array<string | null> = [
        line('PROFILE', profileBody(facts, caps.profile), caps.profile),
        line('LIKES', likesBody(facts, caps.likes), caps.likes),
        line('OPEN SERIES', openSeriesBody(facts, caps.open), caps.open),
        line(
            'RECENTLY FINISHED',
            fit(
                facts.recentlyFinished.map((r) => title(r.title)),
                ', ',
                caps.recent,
            ),
            caps.recent,
        ),
        line('MUSIC', musicBody(facts, caps.music), caps.music),
        line('LIVE TV', liveTvBody(facts, caps.live), caps.live),
    ];

    if (extended) {
        const titles = (items: ReadonlyArray<{ title: string }>): string[] =>
            items.map((i) => title(i.title));
        const movies = facts.movies.map((m) => {
            const details = [
                m.day,
                ...(m.rating !== null ? [`${m.rating}/10`] : []),
                m.finished ? 'finished' : 'not finished',
            ];
            return `${title(m.title)} (${details.join(', ')})`;
        });
        const movieParts: string[] = [];
        if (movies.length > 0)
            movieParts.push(
                `last ${movies.length}: ${fit(movies, '; ', Math.floor(caps.other * 0.85))}`,
            );
        if (facts.typicalMovieMinutes) {
            movieParts.push(`typical runtime of finished movies ${facts.typicalMovieMinutes} min`);
        }
        lines.push(
            line('DROPPED', droppedBody(facts, caps.other), caps.other),
            line(
                'REWATCHES',
                fit(
                    facts.rewatches.map((r) => `${title(r.title)} (${r.times}x)`),
                    ', ',
                    caps.other,
                ),
                caps.other,
            ),
            line('MOVIES', movieParts.join('. '), caps.other),
            line(
                facts.watchlistTotal > facts.watchlist.length
                    ? `WATCHLIST (${facts.watchlistTotal})`
                    : 'WATCHLIST',
                fit(titles(facts.watchlist), ', ', caps.other),
                caps.other,
            ),
            line('FAVOURITES', fit(titles(facts.favourites), ', ', caps.other), caps.other),
            line('MUTED SERIES', fit(titles(facts.mutedSeries), ', ', caps.other), caps.other),
            line('ALERTS ON', fit(titles(facts.followedSeries), ', ', caps.other), caps.other),
            line(
                'HIDDEN FROM CONTINUE WATCHING',
                fit(titles(facts.hiddenFromContinueWatching), ', ', caps.other),
                caps.other,
            ),
        );
    }

    const kept: string[] = [];
    let used = 0;
    const total = DOSSIER_TOTAL_CHARS[size];
    for (const text of lines) {
        if (!text) continue;
        // A section that would break the total cap is dropped whole, lowest priority first.
        if (used + text.length + 1 > total) continue;
        kept.push(text);
        used += text.length + 1;
    }
    // "Cold start" only when every query ran: a failed section is not an empty user.
    const empty = facts.failedSections.length > 0 ? DOSSIER_UNAVAILABLE : DOSSIER_COLD_START;
    return fenceUntrusted('taste_data', kept.length > 0 ? kept.join('\n') : empty);
}

/** The per-request RECENT line (plays of the last 24 hours), fenced; '' when there are none. */
export function renderRecentPlays(plays: readonly RecentPlay[]): string {
    if (plays.length === 0) return '';
    const items = plays
        .slice(0, 10)
        .map((p) => `${title(p.title)}${p.episode ? ` ${p.episode}` : ''}`);
    return fenceUntrusted('taste_data', `RECENT (last 24 h, already seen): ${items.join(', ')}`);
}

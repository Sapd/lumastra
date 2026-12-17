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

/** Label of the stored taste note; the model is told it is a guess. */
export const NARRATIVE_LABEL = 'PROFILE NOTE (a guess from viewing data, may be wrong)';
/** Longest narrative the validator accepts and the renderer shows. */
export const NARRATIVE_MAX_CHARS = 700;
const NARRATIVE_SECTION_CHARS = NARRATIVE_MAX_CHARS + NARRATIVE_LABEL.length + 10;

export const DOSSIER_COLD_START = 'COLD START: no watch history, ratings or listening yet.';

/** The user deleted everything there was: not a new user, so not "cold start". */
export const DOSSIER_ALL_DELETED =
    'The user deleted everything the assistant knew about their taste and history: do not guess it, recommend broadly or ask one quick question.';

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

/** One list entry: the text the model reads plus the stable key the user deletes it by. */
export interface DossierLine {
    key: string;
    text: string;
}

/** What the user deleted on the knowledge page: whole sections and single lines. */
export interface DossierHidden {
    sections: readonly string[];
    items: readonly string[];
}

export const NO_HIDDEN: DossierHidden = { sections: [], items: [] };

/** Section keys in prompt order; a section the user deleted is named by one of these. */
export const DOSSIER_SECTION_KEYS = [
    'narrative',
    'profile',
    'likes',
    'open_series',
    'recently_finished',
    'music',
    'live_tv',
    'dropped',
    'rewatches',
    'movies',
    'watchlist',
    'favourites',
    'muted_series',
    'alerts_on',
    'hidden_continue',
] as const;
export type DossierSectionKey = (typeof DOSSIER_SECTION_KEYS)[number];

/** Plain English names for the knowledge page (it translates by key). */
export const DOSSIER_SECTION_TITLES: Readonly<Record<DossierSectionKey, string>> = {
    narrative: 'Profile note',
    profile: 'Profile',
    likes: 'Ratings',
    open_series: 'Series in progress',
    recently_finished: 'Recently finished',
    music: 'Music',
    live_tv: 'Live TV',
    dropped: 'Dropped series',
    rewatches: 'Rewatches',
    movies: 'Movies',
    watchlist: 'Watchlist',
    favourites: 'Favourites',
    muted_series: 'Muted series',
    alerts_on: 'Alerts on',
    hidden_continue: 'Hidden from Continue Watching',
};

/** A section as the model gets it, with its lines for the knowledge page. */
export interface DossierSection {
    key: DossierSectionKey;
    title: string;
    /** The `LABEL: body` line of the prompt. */
    text: string;
    /** The entries that made it into `text` (what did not fit is not shown). */
    lines: DossierLine[];
}

/** Items joined while they fit; what does not fit becomes "(+N more)". */
function fitLines(
    items: readonly DossierLine[],
    separator: string,
    maxChars: number,
): { text: string; shown: DossierLine[] } {
    let out = '';
    for (let i = 0; i < items.length; i++) {
        const next = out ? `${out}${separator}${items[i].text}` : items[i].text;
        if (next.length > maxChars - MORE_RESERVE) {
            return {
                text: `${out}${out ? separator : ''}(+${items.length - i} more)`,
                shown: items.slice(0, i),
            };
        }
        out = next;
    }
    return { text: out, shown: [...items] };
}

/** One `LABEL: body` line, cut at the cap as a last resort. */
function line(label: string, body: string, maxChars: number): string | null {
    if (!body) return null;
    const text = `${label}: ${body}`;
    return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

const percent = (part: number, whole: number): number =>
    whole > 0 ? Math.round((part / whole) * 100) : 0;

interface Built {
    body: string;
    shown: DossierLine[];
}

type Visible = (items: DossierLine[]) => DossierLine[];

/** A plain list of titles: `<section>:<id>` keys, one fitted line. */
function titleList(
    section: DossierSectionKey,
    items: ReadonlyArray<{ id: string; title: string }>,
    separator: string,
    cap: number,
    visible: Visible,
): Built {
    const fitted = fitLines(
        visible(items.map((i) => ({ key: `${section}:${i.id}`, text: title(i.title) }))),
        separator,
        cap,
    );
    return { body: fitted.text, shown: fitted.shown };
}

function profileParts(facts: DossierFacts): DossierLine[] {
    const parts: DossierLine[] = [];
    const add = (key: string, text: string): void => {
        parts.push({ key: `profile:${key}`, text });
    };
    const prefs = facts.preferences;
    if (prefs) {
        const audio = word(prefs.audioLanguage);
        if (audio)
            add(
                'audio',
                `audio ${audio}${prefs.preferOriginalAudio ? ' (prefers original audio)' : ''}`,
            );
        if (prefs.subtitlesEnabled !== null) {
            const sub = word(prefs.subtitleLanguage);
            add(
                'subtitles',
                prefs.subtitlesEnabled ? `subtitles on${sub ? ` (${sub})` : ''}` : 'subtitles off',
            );
        }
        if (prefs.autoplayNext !== null) {
            add('autoplay', `autoplay next episode ${prefs.autoplayNext ? 'on' : 'off'}`);
        }
    }
    const habits = facts.habits;
    if (habits) {
        const hours = Math.round(habits.minutes / 60);
        add(
            'activity',
            `last ${DOSSIER_WINDOW_DAYS} days: ${habits.sessions} sessions, ${hours} h watched`,
        );
        const days = habits.weekdayMinutes
            .map((minutes, index) => ({ minutes, index }))
            .filter((d) => d.minutes > 0)
            .sort((a, b) => b.minutes - a.minutes || a.index - b.index)
            .slice(0, 2)
            .map((d) => `${WEEKDAYS[d.index]} ${Math.round(d.minutes / 60)} h`);
        if (days.length > 0) add('longest', `longest on ${days.join(', ')}`);
        const total = DAYPARTS.reduce((sum, p) => sum + habits.daypartSessions[p], 0);
        const times = DAYPARTS.map((p) => ({ p, n: habits.daypartSessions[p] }))
            .filter((d) => d.n > 0)
            .sort((a, b) => b.n - a.n || DAYPARTS.indexOf(a.p) - DAYPARTS.indexOf(b.p))
            .slice(0, 2)
            .map((d) => `${d.p} ${percent(d.n, total)}%`);
        if (times.length > 0) add('time', `time of day: ${times.join(', ')}`);
        const deviceLimit = facts.size === 'large' ? 4 : 2;
        const devices = habits.devices
            .slice(0, deviceLimit)
            .map(
                (d) =>
                    `${name(d.label)} ${d.sessions} sessions, mostly ${d.daypart}, most on ${WEEKDAYS[d.topWeekday]}`,
            );
        if (devices.length > 0) add('devices', `devices: ${devices.join('; ')}`);
    }
    return parts;
}

function likesBuilt(facts: DossierFacts, cap: number, visible: Visible): Built {
    const rated = (kind: 'likes' | 'dislikes', items: readonly DossierRated[]): DossierLine[] =>
        visible(
            items.map((r) => ({
                key: `${kind}:${r.id}`,
                text: `${title(r.title)} ${r.rating}`,
            })),
        );
    const likes = rated('likes', facts.likes);
    const dislikes = rated('dislikes', facts.dislikes);
    const parts: string[] = [];
    const shown: DossierLine[] = [];
    if (likes.length > 0) {
        const fitted = fitLines(likes, ', ', Math.floor(cap * 0.7));
        parts.push(`rated ${LIKE_MIN_RATING}+: ${fitted.text}`);
        shown.push(...fitted.shown);
    }
    if (dislikes.length > 0) {
        const fitted = fitLines(dislikes, ', ', Math.floor(cap * 0.3));
        parts.push(`rated ${DISLIKE_MAX_RATING} or lower: ${fitted.text}`);
        shown.push(...fitted.shown);
    }
    return { body: parts.join('. '), shown };
}

function openSeriesBuilt(facts: DossierFacts, cap: number, visible: Visible): Built {
    const items = facts.openSeries.map((s) => {
        const details: string[] = [];
        if (s.episodesLeft !== null) details.push(`${s.episodesLeft} left`);
        if (s.nextAirDay) {
            details.push(
                `${s.nextAirEpisode ? `${s.nextAirEpisode} ` : 'next episode '}airs ${weekdayOf(s.nextAirDay)} ${s.nextAirDay}`,
            );
        }
        details.push(`last watched ${s.lastWatchedDay}`);
        return {
            key: `open_series:${s.id}`,
            text: `${title(s.title)}${s.lastEpisode ? ` ${s.lastEpisode}` : ''} (${details.join('; ')})`,
        };
    });
    const fitted = fitLines(visible(items), ' / ', cap);
    return { body: fitted.text, shown: fitted.shown };
}

function droppedBuilt(facts: DossierFacts, cap: number, visible: Visible): Built {
    const items = facts.dropped.map((s) => {
        const details = [
            `last watched ${s.lastWatchedDay}`,
            `${s.episodesWatched} episodes seen`,
            s.rating !== null ? `rated ${s.rating}` : 'not rated',
        ];
        return {
            key: `dropped:${s.id}`,
            text: `${title(s.title)}${s.lastEpisode ? ` stopped at ${s.lastEpisode}` : ''} (${details.join('; ')})`,
        };
    });
    const fitted = fitLines(visible(items), ' / ', cap);
    return { body: fitted.text, shown: fitted.shown };
}

function musicBuilt(facts: DossierFacts, cap: number, visible: Visible): Built {
    const music = facts.music;
    if (!music) return { body: '', shown: [] };
    const parts: string[] = [];
    const shown: DossierLine[] = [];
    const artists = visible(
        music.artists.map((a) => ({
            key: `music:artist:${a.id}`,
            text: `${name(a.name)} (${a.plays} plays, ${a.activeDays} days)`,
        })),
    );
    if (artists.length > 0) {
        const fitted = fitLines(artists, ', ', Math.floor(cap * 0.8));
        parts.push(`top artists, last ${DOSSIER_WINDOW_DAYS} days: ${fitted.text}`);
        shown.push(...fitted.shown);
    }
    const heard = music.plays + music.skips;
    if (heard > 0) {
        const skips = visible([
            {
                key: 'music:skips',
                text: `skips ${percent(music.skips, heard)}% of ${heard} tracks`,
            },
        ]);
        for (const s of skips) {
            parts.push(s.text);
            shown.push(s);
        }
    }
    return { body: parts.join('; '), shown };
}

function liveTvBuilt(facts: DossierFacts, cap: number, visible: Visible): Built {
    if (!facts.liveTv || facts.liveTv.length === 0) return { body: '', shown: [] };
    const items = facts.liveTv.map((c) => {
        const slot = c.topSlot
            ? `, most often ${WEEKDAYS[c.topSlot.weekday]} ${String(c.topSlot.hour).padStart(2, '0')}:00`
            : '';
        return { key: `live_tv:${c.id}`, text: `${name(c.name)} (${c.views} views${slot})` };
    });
    const fitted = fitLines(visible(items), '; ', cap);
    return { body: fitted.text, shown: fitted.shown };
}

function moviesBuilt(facts: DossierFacts, cap: number, visible: Visible): Built {
    const movies = visible(
        facts.movies.map((m) => {
            const details = [
                m.day,
                ...(m.rating !== null ? [`${m.rating}/10`] : []),
                m.finished ? 'finished' : 'not finished',
            ];
            return { key: `movies:${m.id}`, text: `${title(m.title)} (${details.join(', ')})` };
        }),
    );
    const parts: string[] = [];
    const shown: DossierLine[] = [];
    if (movies.length > 0) {
        const fitted = fitLines(movies, '; ', Math.floor(cap * 0.85));
        parts.push(`last ${movies.length}: ${fitted.text}`);
        shown.push(...fitted.shown);
    }
    if (facts.typicalMovieMinutes) {
        for (const r of visible([
            {
                key: 'movies:typical_runtime',
                text: `typical runtime of finished movies ${facts.typicalMovieMinutes} min`,
            },
        ])) {
            parts.push(r.text);
            shown.push(r);
        }
    }
    return { body: parts.join('. '), shown };
}

/** `WATCHLIST (N)` when more titles exist than the list holds; counts visible entries only. */
function watchlistLabel(facts: DossierFacts, hiddenItems: ReadonlySet<string>): string {
    const hiddenCount = facts.watchlist.filter((w) => hiddenItems.has(`watchlist:${w.id}`)).length;
    const total = facts.watchlistTotal - hiddenCount;
    return total > facts.watchlist.length - hiddenCount ? `WATCHLIST (${total})` : 'WATCHLIST';
}

/**
 * The dossier sections for one user, exactly as the model reads them, with what
 * the user deleted already taken out: a hidden section is omitted, a hidden line
 * is dropped from its list before the list is fitted to its cap. Both the prompt
 * (`renderDossier`) and the knowledge page read this, so they cannot disagree.
 */
export function buildDossierSections(
    facts: DossierFacts,
    size: AssistantContextSize,
    hidden: DossierHidden = NO_HIDDEN,
    narrative: string | null = null,
): DossierSection[] {
    const caps = SECTION_CHARS[size];
    const extended = DOSSIER_LIMITS[size].extended;
    const hiddenSections = new Set(hidden.sections);
    const hiddenItems = new Set(hidden.items);
    const visible: Visible = (items) => items.filter((i) => !hiddenItems.has(i.key));

    const plans: Array<{ key: DossierSectionKey; label: string; cap: number; built: () => Built }> =
        [
            {
                key: 'profile',
                label: 'PROFILE',
                cap: caps.profile,
                built: () => {
                    const fitted = fitLines(visible(profileParts(facts)), '; ', caps.profile);
                    return { body: fitted.text, shown: fitted.shown };
                },
            },
            {
                key: 'likes',
                label: 'LIKES',
                cap: caps.likes,
                built: () => likesBuilt(facts, caps.likes, visible),
            },
            {
                key: 'open_series',
                label: 'OPEN SERIES',
                cap: caps.open,
                built: () => openSeriesBuilt(facts, caps.open, visible),
            },
            {
                key: 'recently_finished',
                label: 'RECENTLY FINISHED',
                cap: caps.recent,
                built: () =>
                    titleList(
                        'recently_finished',
                        facts.recentlyFinished,
                        ', ',
                        caps.recent,
                        visible,
                    ),
            },
            {
                key: 'music',
                label: 'MUSIC',
                cap: caps.music,
                built: () => musicBuilt(facts, caps.music, visible),
            },
            {
                key: 'live_tv',
                label: 'LIVE TV',
                cap: caps.live,
                built: () => liveTvBuilt(facts, caps.live, visible),
            },
        ];

    // The stored taste note: large only, first, and labelled as a guess. It is
    // model output derived from viewing data, so it goes through the same
    // one-line escaping as a title and sits inside the same fence.
    if (extended && narrative) {
        plans.unshift({
            key: 'narrative',
            label: NARRATIVE_LABEL,
            cap: NARRATIVE_SECTION_CHARS,
            built: () => {
                const text = untrustedInline(narrative, NARRATIVE_MAX_CHARS);
                return { body: text, shown: [{ key: 'narrative:text', text }] };
            },
        });
    }

    if (extended) {
        plans.push(
            {
                key: 'dropped',
                label: 'DROPPED',
                cap: caps.other,
                built: () => droppedBuilt(facts, caps.other, visible),
            },
            {
                key: 'rewatches',
                label: 'REWATCHES',
                cap: caps.other,
                built: () => {
                    const fitted = fitLines(
                        visible(
                            facts.rewatches.map((r) => ({
                                key: `rewatches:${r.id}`,
                                text: `${title(r.title)} (${r.times}x)`,
                            })),
                        ),
                        ', ',
                        caps.other,
                    );
                    return { body: fitted.text, shown: fitted.shown };
                },
            },
            {
                key: 'movies',
                label: 'MOVIES',
                cap: caps.other,
                built: () => moviesBuilt(facts, caps.other, visible),
            },
            {
                key: 'watchlist',
                label: watchlistLabel(facts, hiddenItems),
                cap: caps.other,
                built: () => titleList('watchlist', facts.watchlist, ', ', caps.other, visible),
            },
            {
                key: 'favourites',
                label: 'FAVOURITES',
                cap: caps.other,
                built: () => titleList('favourites', facts.favourites, ', ', caps.other, visible),
            },
            {
                key: 'muted_series',
                label: 'MUTED SERIES',
                cap: caps.other,
                built: () =>
                    titleList('muted_series', facts.mutedSeries, ', ', caps.other, visible),
            },
            {
                key: 'alerts_on',
                label: 'ALERTS ON',
                cap: caps.other,
                built: () =>
                    titleList('alerts_on', facts.followedSeries, ', ', caps.other, visible),
            },
            {
                key: 'hidden_continue',
                label: 'HIDDEN FROM CONTINUE WATCHING',
                cap: caps.other,
                built: () =>
                    titleList(
                        'hidden_continue',
                        facts.hiddenFromContinueWatching,
                        ', ',
                        caps.other,
                        visible,
                    ),
            },
        );
    }

    const kept: DossierSection[] = [];
    let used = 0;
    const total = DOSSIER_TOTAL_CHARS[size];
    for (const plan of plans) {
        if (hiddenSections.has(plan.key)) continue;
        const built = plan.built();
        const text = line(plan.label, built.body, plan.cap);
        if (!text) continue;
        // A section that would break the total cap is dropped whole, lowest priority first.
        if (used + text.length + 1 > total) continue;
        kept.push({
            key: plan.key,
            title: DOSSIER_SECTION_TITLES[plan.key],
            text,
            lines: built.shown,
        });
        used += text.length + 1;
    }
    return kept;
}

/**
 * The dossier text for one user, fenced as `taste_data`. An empty dossier is
 * the cold-start line, so the model knows there is nothing to go on.
 */
export function renderDossier(
    facts: DossierFacts,
    size: AssistantContextSize,
    hidden: DossierHidden = NO_HIDDEN,
    narrative: string | null = null,
): string {
    const kept = buildDossierSections(facts, size, hidden, narrative).map((s) => s.text);
    // "Cold start" only when every query ran: a failed section is not an empty user.
    let empty = facts.failedSections.length > 0 ? DOSSIER_UNAVAILABLE : DOSSIER_COLD_START;
    // Nothing left because the user deleted it all is not a new user either.
    if (
        kept.length === 0 &&
        (hidden.sections.length > 0 || hidden.items.length > 0) &&
        buildDossierSections(facts, size).length > 0
    ) {
        empty = DOSSIER_ALL_DELETED;
    }
    return fenceUntrusted('taste_data', kept.length > 0 ? kept.join('\n') : empty);
}

/**
 * A play is dropped when the user deleted a section or line it would appear in:
 * a movie as `movies:<id>` / `recently_finished:<id>`, an episode by its series
 * as `open_series:<seriesId>` / `recently_finished:<seriesId>`.
 */
function recentPlayHidden(play: RecentPlay, hidden: DossierHidden): boolean {
    if (!play.id || !play.kind) return false;
    const sections =
        play.kind === 'movie'
            ? ['movies', 'recently_finished']
            : ['open_series', 'recently_finished'];
    return sections.some(
        (section) =>
            hidden.sections.includes(section) || hidden.items.includes(`${section}:${play.id}`),
    );
}

/** The per-request RECENT line (plays of the last 24 hours), fenced; '' when there are none. */
export function renderRecentPlays(
    plays: readonly RecentPlay[],
    hidden: DossierHidden = NO_HIDDEN,
): string {
    const shown = plays.filter((p) => !recentPlayHidden(p, hidden));
    if (shown.length === 0) return '';
    const items = shown
        .slice(0, 10)
        .map((p) => `${title(p.title)}${p.episode ? ` ${p.episode}` : ''}`);
    return fenceUntrusted('taste_data', `RECENT (last 24 h, already seen): ${items.join(', ')}`);
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What Live TV a viewer probably wants, from their own viewing, and which
 * upcoming guide entries match it.
 *
 * Three signals, strongest first:
 *
 * 1. clubs: a team that appears in matches the viewer watched on at least two
 *    different days ("RB Leipzig - Borussia Dortmund" and, a week later,
 *    "Borussia Dortmund - Mainz" make Dortmund a followed club; the opponents
 *    appear once each);
 * 2. competitions: a league or cup (Bundesliga, Champions League, NFL ...)
 *    watched on at least two days;
 * 3. shows: the same programme title watched on at least two days (a daily
 *    news slot, a weekly magazine, a series).
 *
 * A fourth, weaker signal needs no programme history: a channel tuned on the
 * same weekday around the same hour on two or more dates (a viewer who opens
 * a sports channel every Friday evening). It suggests what that channel shows
 * in that slot.
 *
 * Pure functions: no database, no clock unless passed. The picks task supplies
 * the rows (see `livetv-picks.service.ts`).
 *
 * @module server/services/livetv/livetv-picks/inference
 */

import {
    EPISODE_SIDE,
    SPORT_CONTEXT,
    isOddHourSlot,
    normalizeGuideTitle,
} from '../guide-repeats.js';

// ---------------------------------------------------------------------------
// Fixtures and competitions
// ---------------------------------------------------------------------------

export interface Fixture {
    home: string;
    away: string;
}

export interface ParsedProgramme {
    /** Display name of the league or cup, when one is named. */
    competition: string | null;
    /** Matches the title names, or (for a conference) the description lists. */
    fixtures: Fixture[];
    /** The programme is about sport (a match, a league, a sports genre). */
    sport: boolean;
}

/** Specific before general: "2. Bundesliga" must win over "Bundesliga". */
const COMPETITIONS: ReadonlyArray<readonly [RegExp, string]> = [
    [/(?<![\p{L}\p{N}])2\.?\s*(?:bundesliga|bl)(?![\p{L}\p{N}])/iu, '2. Bundesliga'],
    [/(?<![\p{L}\p{N}])3\.\s*liga(?![\p{L}\p{N}])/iu, '3. Liga'],
    [/frauen[- ]bundesliga|google pixel frauen/iu, 'Frauen-Bundesliga'],
    [/handball[- ]bundesliga|\bhbl\b/iu, 'Handball-Bundesliga'],
    [/basketball[- ]bundesliga|\bbbl\b/iu, 'Basketball-Bundesliga'],
    [/admiral[- ]?(?:bundesliga|bl)|österreichische bundesliga/iu, 'Admiral Bundesliga'],
    [/bundesliga|(?<![\p{L}\p{N}.])bl:/iu, 'Bundesliga'],
    [/dfb[- ]pokal/iu, 'DFB-Pokal'],
    [/champions[- ]league|uefa cl\b/iu, 'Champions League'],
    [/europa[- ]league/iu, 'Europa League'],
    [/conference[- ]league/iu, 'Conference League'],
    [/premier[- ]league/iu, 'Premier League'],
    [/\bla\s?liga\b/iu, 'LaLiga'],
    [/\bserie a\b/iu, 'Serie A'],
    [/\bligue 1\b/iu, 'Ligue 1'],
    [/eredivisie/iu, 'Eredivisie'],
    [/\bnfl\b/iu, 'NFL'],
    [/\bnba\b/iu, 'NBA'],
    [/\bnhl\b/iu, 'NHL'],
    [/\bdel\b.*eishockey|eishockey.*\bdel\b/iu, 'DEL'],
    [/formel 1|formula 1|\bf1\b/iu, 'Formula 1'],
    [/darts[- ](?:wm|world championship)|pdc/iu, 'Darts'],
];

/** Words that open a title without naming a side: "Live", "LIVE:", "Live BL:". */
const LEADING_NOISE = /^(?:live|ᴸᶦᵛᵉ|direkt|re-?live)\s*[:\-–]?\s*/iu;
/** A league abbreviation in front of the home side: "NFL Seahawks @ Eagles". */
const LEADING_LEAGUE = /^(?:nfl|nba|nhl|mlb|2\.\s*bl|bl)\s*:?\s+/iu;
/** Sports the shared guide rule does not name. */
const MORE_SPORTS =
    /handball|basketball|eishockey|ice hockey|hockey|tennis|darts|boxen|boxing|volleyball|formel|formula|motogp|biathlon|(?<![\p{L}\p{N}])ski(?![\p{L}\p{N}])/iu;
const MAX_SIDE_WORDS = 4;
/** Words that make a "side" a show, not a team: "Sky90 - Die Fußballdebatte", "Sportschau - Bundesliga am Sonntag". */
const NOT_A_SIDE =
    /debatte|talk|magazin|highlights|zusammenfassung|derbytage|doku|reportage|vorbericht|analyse|studio|kompakt|sportschau|sky90|stammtisch|countdown|\bshow\b|\bam (?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b|\bepisode\b|\bfolge\b|\btennis\b|\bdarts\b|\bhandball\b|\bbasketball\b|fu(?:ß|ss)ball|\bfootball\b|\bfinals?\b|\bcup\b|\bliga\b|\bleague\b|bundesliga|\bopen\b|grand prix|qualifying|training|\b(?:wm|em)\b/iu;
const LIVE_MARKER = /(?<![\p{L}\p{N}])(?:live|direkt|ᴸᶦᵛᵉ)(?![\p{L}\p{N}])/iu;
const CONFERENCE = /konferenz|conference|multi-?view/iu;
const FILLER =
    /^(?:sendepause|es folgt|programmpause|programmhinweis|teleshopping|dauerwerbesendung|no description|sendeschluss)/iu;

/** Programmes that hold a channel's place but are not a show anyone follows. */
export function isFillerTitle(title: string): boolean {
    return FILLER.test(title.trim());
}

export function competitionOf(text: string): string | null {
    for (const [pattern, name] of COMPETITIONS) if (pattern.test(text)) return name;
    return null;
}

function wordCount(text: string): number {
    return text.split(/\s+/).filter(Boolean).length;
}

/** A side: trimmed, no trailing ", 14. Spieltag" or "(Highlights)", a few words, has letters. */
function cleanSide(raw: string, right: boolean): string | null {
    let side = raw.trim();
    if (right) side = side.split(/,|\s\(|\s\|/u)[0].trim();
    side = side
        .replace(LEADING_NOISE, '')
        .replace(LEADING_LEAGUE, '')
        .replace(LEADING_NOISE, '')
        .replace(/[ᴸᶦᵛᵉ]+$/u, '')
        .trim();
    if (side === '' || !/\p{L}/u.test(side)) return null;
    if (wordCount(side) > MAX_SIDE_WORDS) return null;
    if (right && EPISODE_SIDE.test(side)) return null;
    if (NOT_A_SIDE.test(side)) return null;
    return side;
}

/** One "A - B" / "A vs B" / "A @ B" / "A v B" / "A gegen B" pairing, or null. */
export function parseFixture(text: string): Fixture | null {
    // "Live BL: RB Leipzig - Borussia Dortmund, ...": the part before the last
    // colon is a label, not a side.
    const afterLabel = text.includes(':') ? text.slice(text.lastIndexOf(':') + 1) : text;
    const body = afterLabel.trim();
    let parts = body.split(/\s(?:vs\.?|v|gegen|@)\s/iu);
    if (parts.length !== 2) parts = body.split(/\s[-–—]\s/u);
    if (parts.length !== 2) return null;
    const home = cleanSide(parts[0], false);
    const away = cleanSide(parts[1], true);
    if (!home || !away) return null;
    return { home, away };
}

/** Every pairing a conference listing names: "Der 16. Spieltag mit A - B, C - D und E - F." */
function descriptionFixtures(description: string): Fixture[] {
    const out: Fixture[] = [];
    // A sentence ends after a word, not after "16." or "1." (matchday, club numbers).
    const firstSentence = description.split(/(?<=\p{Ll})\.\s/u)[0] ?? description;
    // "... mit A - B": keep what follows the last "mit/with/including".
    const listing = firstSentence.split(/\s(?:mit|with|including)\s/iu).pop() ?? firstSentence;
    for (const chunk of listing.split(/,|;|\sund\s|\sand\s/iu)) {
        const fixture = parseFixture(chunk.replace(/\.$/, ''));
        if (fixture) out.push(fixture);
    }
    return out;
}

export function parseProgramme(
    title: string,
    description: string | null | undefined,
    genres: readonly string[] | string | null | undefined,
): ParsedProgramme {
    const genreText = typeof genres === 'string' ? genres : (genres ?? []).join(' ');
    const competition = competitionOf(title) ?? competitionOf(genreText);
    const sportWords =
        SPORT_CONTEXT.test(title) ||
        SPORT_CONTEXT.test(genreText) ||
        MORE_SPORTS.test(title) ||
        MORE_SPORTS.test(genreText) ||
        competition !== null;
    const titleFixture = sportWords ? parseFixture(title) : null;
    let fixtures: Fixture[] = titleFixture ? [titleFixture] : [];
    // A conference ("Sonntags-Konferenz") names its matches in the description.
    // Only a conference: a magazine or documentary that mentions matches is not one.
    if (fixtures.length === 0 && sportWords && description && CONFERENCE.test(title)) {
        fixtures = descriptionFixtures(description);
    }
    return {
        competition: competition ?? (sportWords && description ? competitionOf(description) : null),
        fixtures,
        sport: sportWords,
    };
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

/** Club-name prefixes and suffixes that say nothing about which club it is. */
const GENERIC_TEAM_WORDS = new Set([
    'fc',
    'sc',
    'sv',
    'bv',
    'tsg',
    'vfl',
    'vfb',
    'ac',
    'as',
    'cf',
    'afc',
    'tsv',
    'sg',
    'fsv',
    'ssv',
    'spvgg',
    'ev',
    'ec',
    'rb',
    'fk',
    'sk',
    'bsc',
    'kv',
    'ud',
    'cd',
    'live',
]);

const tokenCache = new Map<string, string[]>();

/** The words that identify a team: "1. FC Köln" -> ["koln"], "RB Leipzig" -> ["leipzig"]. */
export function teamTokens(name: string): string[] {
    const hit = tokenCache.get(name);
    if (hit) return hit;
    const tokens = normalizeGuideTitle(name)
        .split(' ')
        .filter((w) => w.length > 1 && !/^\d+$/.test(w) && !GENERIC_TEAM_WORDS.has(w));
    if (tokenCache.size > 20_000) tokenCache.clear();
    tokenCache.set(name, tokens);
    return tokens;
}

/** Words that make another team of the same club: reserves, youth, women. Both sides must agree on them. */
const DISTINGUISHING_TEAM_WORDS = new Set([
    'ii',
    'iii',
    'u17',
    'u19',
    'u21',
    'u23',
    'frauen',
    'damen',
    'women',
    'womens',
    'ladies',
    'amateure',
    'reserves',
    'youth',
]);

/**
 * "Dortmund" and "Borussia Dortmund" are one team; "Eintracht Frankfurt" and
 * "Eintracht Braunschweig" are not, nor are "Dortmund" and "Dortmund II" or a
 * women's team. "Madrid" alone matches either Madrid club: the guide rarely
 * shortens a name that far.
 */
export function sameTeam(a: readonly string[], b: readonly string[]): boolean {
    if (a.length === 0 || b.length === 0) return false;
    const marks = (t: readonly string[]): string =>
        t
            .filter((w) => DISTINGUISHING_TEAM_WORDS.has(w))
            .sort()
            .join(' ');
    if (marks(a) !== marks(b)) return false;
    const [small, large] = a.length <= b.length ? [a, b] : [b, a];
    const set = new Set(large);
    return small.every((w) => set.has(w)) && small.some((w) => w.length >= 4);
}

// ---------------------------------------------------------------------------
// Interests
// ---------------------------------------------------------------------------

/** One programme the viewer had on (see livetv_programme_views). */
export interface WatchedProgramme {
    title: string;
    description: string | null;
    genres: readonly string[] | null;
    programmeStart: Date;
    programmeEnd: Date;
    /** Seconds it was on, summed over heartbeats (a gap between two visits does not count). */
    watchedSeconds: number;
}

/** One tune of a channel (livetv_channel_watch_history), already mapped to the lineup channel. */
export interface ChannelTune {
    channelId: string;
    watchedAt: Date;
}

export interface FollowedClub {
    name: string;
    tokens: string[];
    days: number;
}
export interface FollowedCompetition {
    name: string;
    days: number;
}
export interface FollowedShow {
    titleKey: string;
    title: string;
    days: number;
    /** Local hours (0-23) the viewer had it on: the habit is that slot, not every airing. */
    hours: number[];
}
export interface SlotHabit {
    channelId: string;
    /** 0 = Sunday, in the viewer zone. */
    weekday: number;
    /** Hour the habit starts (0-23), in the viewer zone. */
    hour: number;
    days: number;
}

export interface LiveTvInterests {
    clubs: FollowedClub[];
    competitions: FollowedCompetition[];
    shows: FollowedShow[];
    slots: SlotHabit[];
}

/** Watched long enough to count: 10 minutes, or half of a shorter programme. */
export const MIN_WATCH_MS = 10 * 60_000;
/** Distinct days a club, competition, show or slot needs to count as followed. */
export const MIN_DAYS = 2;

export function watchedEnough(view: WatchedProgramme): boolean {
    const length = view.programmeEnd.getTime() - view.programmeStart.getTime();
    if (length <= 0) return false;
    return view.watchedSeconds * 1000 >= Math.min(MIN_WATCH_MS, length / 2);
}

/** Two airings of one match closer than this are the live one and its replay. */
const REPLAY_WINDOW_MS = 4 * 24 * 60 * 60_000;

function zoned(date: Date, timeZone: string): { day: string; weekday: number; hour: number } {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        weekday: 'short',
        hourCycle: 'h23',
    }).formatToParts(date);
    const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? '';
    const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return {
        day: `${get('year')}-${get('month')}-${get('day')}`,
        weekday: weekdays.indexOf(get('weekday')),
        hour: Number(get('hour')),
    };
}

/** Day of an instant in the zone: "2026-12-19". */
export function zonedDay(date: Date, timeZone: string): string {
    return zoned(date, timeZone).day;
}

export function zonedWeekdayHour(date: Date, timeZone: string): { weekday: number; hour: number } {
    const z = zoned(date, timeZone);
    return { weekday: z.weekday, hour: z.hour };
}

/**
 * Slot habits from channel tunes: the same channel on the same weekday, in the
 * same or the neighbouring hour, on at least MIN_DAYS dates. Zapping within one
 * evening is one date.
 */
export function inferSlotHabits(tunes: readonly ChannelTune[], timeZone: string): SlotHabit[] {
    const byKey = new Map<
        string,
        { channelId: string; weekday: number; hours: number[]; days: Set<string> }
    >();
    for (const tune of tunes) {
        const z = zoned(tune.watchedAt, timeZone);
        const key = `${tune.channelId}|${z.weekday}`;
        const entry = byKey.get(key) ?? {
            channelId: tune.channelId,
            weekday: z.weekday,
            hours: [],
            days: new Set<string>(),
        };
        entry.hours.push(z.hour);
        entry.days.add(`${z.day}|${z.hour}`);
        byKey.set(key, entry);
    }
    const out: SlotHabit[] = [];
    for (const entry of byKey.values()) {
        // The hour seen on most dates; a neighbouring hour counts toward it.
        let best: SlotHabit | null = null;
        for (const hour of new Set(entry.hours)) {
            const dates = new Set<string>();
            for (const d of entry.days) {
                const [day, h] = d.split('|');
                if (Math.abs(Number(h) - hour) <= 1) dates.add(day);
            }
            if (!best || dates.size > best.days || (dates.size === best.days && hour < best.hour)) {
                best = {
                    channelId: entry.channelId,
                    weekday: entry.weekday,
                    hour,
                    days: dates.size,
                };
            }
        }
        if (best && best.days >= MIN_DAYS) out.push(best);
    }
    return out.sort((a, b) => b.days - a.days || a.weekday - b.weekday || a.hour - b.hour);
}

export function inferInterests(
    views: readonly WatchedProgramme[],
    tunes: readonly ChannelTune[],
    timeZone: string,
): LiveTvInterests {
    const clubs: Array<{ name: string; tokens: string[]; days: Set<string> }> = [];
    const competitions = new Map<string, Set<string>>();
    const shows = new Map<string, { title: string; days: Set<string>; hours: Set<number> }>();

    // Matches already counted: a replay of one of them a day later is not a second day.
    const counted: Array<{ fixture: Fixture; at: number }> = [];
    const ordered = [...views].sort(
        (a, b) => a.programmeStart.getTime() - b.programmeStart.getTime(),
    );
    for (const view of ordered) {
        if (!watchedEnough(view) || isFillerTitle(view.title)) continue;
        const day = zonedDay(view.programmeStart, timeZone);
        const parsed = parseProgramme(view.title, view.description, view.genres);
        const single = parsed.fixtures.length === 1 ? parsed.fixtures[0] : null;
        const at = view.programmeStart.getTime();
        if (
            single &&
            counted.some((c) => at - c.at <= REPLAY_WINDOW_MS && sameFixture(c.fixture, single))
        ) {
            continue;
        }
        if (single) counted.push({ fixture: single, at });
        if (parsed.competition) {
            const days = competitions.get(parsed.competition) ?? new Set<string>();
            days.add(day);
            competitions.set(parsed.competition, days);
        }
        if (parsed.fixtures.length > 0) {
            // A conference shows many matches: it says the viewer follows the
            // league, not each of the twenty clubs in it.
            for (const fixture of single ? [single] : []) {
                for (const side of [fixture.home, fixture.away]) {
                    const tokens = teamTokens(side);
                    if (tokens.length === 0) continue;
                    const known = clubs.find((c) => sameTeam(c.tokens, tokens));
                    if (known) {
                        known.days.add(day);
                        // Keep the fuller name ("Borussia Dortmund" over "Dortmund").
                        if (tokens.length > known.tokens.length) {
                            known.tokens = tokens;
                            known.name = side;
                        }
                    } else {
                        clubs.push({ name: side, tokens, days: new Set([day]) });
                    }
                }
            }
            continue;
        }
        const key = normalizeGuideTitle(view.title);
        if (!key) continue;
        const show = shows.get(key) ?? {
            title: view.title,
            days: new Set<string>(),
            hours: new Set<number>(),
        };
        show.days.add(day);
        show.hours.add(zonedWeekdayHour(view.programmeStart, timeZone).hour);
        shows.set(key, show);
    }

    return {
        clubs: clubs
            .filter((c) => c.days.size >= MIN_DAYS)
            .map((c) => ({ name: c.name, tokens: c.tokens, days: c.days.size }))
            .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name)),
        competitions: [...competitions]
            .filter(([, days]) => days.size >= MIN_DAYS)
            .map(([name, days]) => ({ name, days: days.size }))
            .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name)),
        shows: [...shows]
            .filter(([, s]) => s.days.size >= MIN_DAYS)
            .map(([titleKey, s]) => ({
                titleKey,
                title: s.title,
                days: s.days.size,
                hours: [...s.hours].sort((a, b) => a - b),
            }))
            .sort((a, b) => b.days - a.days || a.title.localeCompare(b.title)),
        slots: inferSlotHabits(tunes, timeZone),
    };
}

/** Nothing to look for: no club, competition, show or slot. */
export function hasInterests(interests: LiveTvInterests): boolean {
    return (
        interests.clubs.length +
            interests.competitions.length +
            interests.shows.length +
            interests.slots.length >
        0
    );
}

// ---------------------------------------------------------------------------
// Matching the guide
// ---------------------------------------------------------------------------

const parsedCache = new WeakMap<object, ParsedProgramme>();

/** parseProgramme once per guide row, however many viewers it is matched for. */
function parsedOf(c: GuideCandidate): ParsedProgramme {
    let parsed = parsedCache.get(c);
    if (!parsed) {
        parsed = parseProgramme(c.title, c.description, c.genres);
        parsedCache.set(c, parsed);
    }
    return parsed;
}

/** One upcoming programme, with the lineup channels that air it. */
export interface GuideCandidate {
    title: string;
    description: string | null;
    genres: readonly string[] | null;
    start: Date;
    end: Date;
    /** Lineup channel ids airing it, in lineup order. */
    channelIds: readonly string[];
    /** Probably a repeat (see guide-repeats.ts). */
    repeat: boolean;
}

export type PickReason = 'club' | 'competition' | 'show' | 'slot';

export interface Pick {
    titleKey: string;
    title: string;
    description: string | null;
    start: Date;
    end: Date;
    channelIds: string[];
    reason: PickReason;
    /** The club, competition or show this matched. */
    reasonLabel: string;
    competition: string | null;
    fixture: Fixture | null;
    score: number;
}

const REASON_SCORE: Record<PickReason, number> = {
    club: 400,
    competition: 300,
    show: 200,
    slot: 100,
};

/** A slot habit covers a programme that is on during that weekday and hour. */
function slotCovers(slot: SlotHabit, candidate: GuideCandidate, timeZone: string): boolean {
    if (!candidate.channelIds.includes(slot.channelId)) return false;
    // The programme airs at the habit's hour (start inside it, or running through its first half hour).
    const probe = [candidate.start, new Date(candidate.start.getTime() + 15 * 60_000)];
    return probe.some((at) => {
        if (at.getTime() >= candidate.end.getTime()) return false;
        const z = zonedWeekdayHour(at, timeZone);
        return z.weekday === slot.weekday && Math.abs(z.hour - slot.hour) <= 1;
    });
}

/**
 * Upcoming programmes that match the interests, best reason per programme.
 * Repeats and filler are never picks. The score orders reasons (club >
 * competition > show > slot) and, within a reason, how established it is.
 */
export function matchGuide(
    interests: LiveTvInterests,
    candidates: readonly GuideCandidate[],
    timeZone: string,
): Pick[] {
    const picks: Pick[] = [];
    for (const candidate of candidates) {
        if (candidate.repeat || isFillerTitle(candidate.title) || candidate.channelIds.length === 0)
            continue;
        const parsed = parsedOf(candidate);
        const titleKey = normalizeGuideTitle(candidate.title);
        let best: Omit<
            Pick,
            'titleKey' | 'title' | 'description' | 'start' | 'end' | 'channelIds'
        > | null = null;
        const offer = (
            reason: PickReason,
            label: string,
            strength: number,
            fixture: Fixture | null,
        ): void => {
            const score = REASON_SCORE[reason] + Math.min(strength, 50);
            if (!best || score > best.score) {
                best = {
                    reason,
                    reasonLabel: label,
                    competition: parsed.competition,
                    fixture,
                    score,
                };
            }
        };

        for (const fixture of parsed.fixtures) {
            for (const side of [fixture.home, fixture.away]) {
                const tokens = teamTokens(side);
                const club = interests.clubs.find((c) => sameTeam(c.tokens, tokens));
                // A conference only counts at full strength when it is one match.
                // A followed club inside a conference ranks with the league, not above it.
                if (club && parsed.fixtures.length === 1)
                    offer('club', club.name, club.days, fixture);
                else if (club)
                    offer('competition', parsed.competition ?? club.name, club.days, fixture);
            }
        }
        // A league counts for a match or a conference, not for a magazine about it.
        if (parsed.competition && parsed.fixtures.length > 0) {
            const competition = interests.competitions.find((c) => c.name === parsed.competition);
            if (competition)
                offer(
                    'competition',
                    competition.name,
                    competition.days,
                    parsed.fixtures[0] ?? null,
                );
        }
        if (parsed.fixtures.length === 0) {
            const show = interests.shows.find((s) => s.titleKey === titleKey);
            const hour = zonedWeekdayHour(candidate.start, timeZone).hour;
            const nearHabit = (h: number): boolean =>
                Math.min(Math.abs(h - hour), 24 - Math.abs(h - hour)) <= 1;
            if (show && show.hours.some(nearHabit)) offer('show', show.title, show.days, null);
        }
        for (const slot of interests.slots) {
            if (slotCovers(slot, candidate, timeZone))
                offer('slot', slot.channelId, slot.days, parsed.fixtures[0] ?? null);
        }

        if (best) {
            const chosen: Omit<
                Pick,
                'titleKey' | 'title' | 'description' | 'start' | 'end' | 'channelIds'
            > = best;
            // A slot pick airs on the habit's channel: put that one first.
            const channelIds =
                chosen.reason === 'slot'
                    ? [
                          chosen.reasonLabel,
                          ...candidate.channelIds.filter((id) => id !== chosen.reasonLabel),
                      ]
                    : [...candidate.channelIds];
            picks.push({
                titleKey,
                title: candidate.title,
                description: candidate.description,
                start: candidate.start,
                end: candidate.end,
                channelIds,
                ...chosen,
            });
        }
    }
    picks.sort((a, b) => b.score - a.score || a.start.getTime() - b.start.getTime());
    // One match under two titles ("Live NFL: A @ B" and "Live NFL: A @ B - B - A") is one pick.
    const out: Pick[] = [];
    for (const pick of picks) {
        const twin = pick.fixture
            ? out.find(
                  (o) =>
                      o.fixture !== null &&
                      Math.abs(o.start.getTime() - pick.start.getTime()) <= SAME_BROADCAST_MS &&
                      sameFixture(o.fixture, pick.fixture as Fixture),
              )
            : undefined;
        if (twin) {
            for (const id of pick.channelIds)
                if (!twin.channelIds.includes(id)) twin.channelIds.push(id);
            continue;
        }
        out.push(pick);
    }
    return out;
}

/** Two airings of the same match closer than this are one broadcast on two feeds, not a replay. */
const SAME_BROADCAST_MS = 30 * 60_000;

function sameFixture(a: Fixture, b: Fixture): boolean {
    const [ah, aa, bh, ba] = [a.home, a.away, b.home, b.away].map(teamTokens);
    return (sameTeam(ah, bh) && sameTeam(aa, ba)) || (sameTeam(ah, ba) && sameTeam(aa, bh));
}

/**
 * Marks the replays of a match. The guide names a replay differently from the
 * live airing ("Live BL: A - B" at 18:30, "BL: A - B" at 01:45 and "Bundesliga
 * 26/27: A - B" the next morning), so titles cannot tell them apart: the same
 * two teams aired earlier (within the airings passed in, which should reach a
 * day or two into the past) make every later airing a repeat. A conference
 * (several matches) is never marked by this rule. A match without "Live" in
 * its title that starts between 02:00 and 12:00 is a replay too.
 */
export function markFixtureRepeats<T extends GuideCandidate>(
    airings: readonly T[],
    timeZone: string,
): T[] {
    const fixtures = airings.map((a) => {
        const parsed = parseProgramme(a.title, a.description, a.genres);
        return parsed.fixtures.length === 1 && !CONFERENCE.test(a.title)
            ? parsed.fixtures[0]
            : null;
    });
    return airings.map((airing, i) => {
        const fixture = fixtures[i];
        if (airing.repeat || !fixture) return airing;
        // No "Live" in the title and a night or morning slot: a replay (live
        // football, handball and the like are afternoon and evening here).
        if (!LIVE_MARKER.test(airing.title) && isOddHourSlot(airing.start, timeZone)) {
            return { ...airing, repeat: true };
        }
        const start = airing.start.getTime();
        const earlier = airings.some((other, j) => {
            const theirs = fixtures[j];
            return (
                j !== i &&
                theirs !== null &&
                other.start.getTime() <= start - SAME_BROADCAST_MS &&
                sameFixture(fixture, theirs)
            );
        });
        return earlier ? { ...airing, repeat: true } : airing;
    });
}

/** Ends this soon: not worth a card any more. */
export const MIN_REMAINING_MS = 10 * 60_000;
/** How far ahead an upcoming programme shows on the home page. */
export const SHOW_AHEAD_MS = 2 * 60 * 60_000;

/**
 * The picks for the home page right now: live or starting within two hours,
 * not dismissed, at most `limit`. Order: reason score, live before upcoming,
 * then the earliest start.
 */
export function selectForNow<T extends { start: Date; end: Date; score: number; titleKey: string }>(
    picks: readonly T[],
    now: number,
    dismissed: ReadonlySet<string>,
    limit = 2,
): T[] {
    const isLive = (p: T): boolean => p.start.getTime() <= now && now < p.end.getTime();
    return picks
        .filter(
            (p) =>
                p.end.getTime() - now >= MIN_REMAINING_MS &&
                p.start.getTime() - now <= SHOW_AHEAD_MS &&
                !dismissed.has(dismissalKey(p.titleKey, p.start)),
        )
        .sort(
            (a, b) =>
                b.score - a.score ||
                Number(isLive(b)) - Number(isLive(a)) ||
                a.start.getTime() - b.start.getTime(),
        )
        .slice(0, limit);
}

export function dismissalKey(titleKey: string, start: Date): string {
    return `${titleKey}|${start.toISOString()}`;
}

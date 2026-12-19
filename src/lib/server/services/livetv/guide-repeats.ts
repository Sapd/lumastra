// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Which TV guide rows are probably repeats.
 *
 * An XMLTV feed has no live/repeat flag, and a small model reads "Bayern -
 * Dortmund, Friday 10:00" as the next game when it is the replay of last
 * night's. So the server decides, with three rules, and the model only sees
 * `repeat: true`:
 *
 * 1. the title or description carries a strong marker (Wiederholung, Wdh,
 *    Re-Live, Aufzeichnung, Záznam, Replica, "(R)", replay, repeat), or the
 *    TITLE says "Highlights" (a description that merely announces highlights
 *    afterwards marks nothing);
 * 2. the row is a MATCH (a sports-like pairing, see `isMatchShapedTitle`) and
 *    an earlier airing of the same match exists (earlier in the result set, or
 *    in the caller's lookup). A daily show or a series has one title for many
 *    episodes: recurrence never marks those;
 * 3. a match that starts between 02:00 and 12:00 local time AND has another
 *    airing of the same match known (live matches are afternoon and evening;
 *    the morning and night slots replay them). A match that is live now, or
 *    that is listed once (boxing, NBA, F1 at 04:00), is live, not a repeat.
 *
 * Pure functions: no database, no clock unless `options.now` says so. The tool
 * supplies the data.
 *
 * @module server/services/livetv/guide-repeats
 */

const STRONG_MARKER = new RegExp(
    '(?<![\\p{L}\\p{N}])(?:wiederholung|wdh|re-?live|aufzeichnung|z[áa]znam|replica|replay|repeat)(?![\\p{L}\\p{N}])|\\(R\\)',
    'iu',
);

/** Weak: only the title counts ("Topliga Highlights"). A description may announce them for later. */
const TITLE_ONLY_MARKER = /(?<![\p{L}\p{N}])highlights(?![\p{L}\p{N}])/iu;

/** Words that say a title is about a match or a league. */
export const SPORT_CONTEXT =
    /fu(?:ß|ss)ball|football|soccer|bundesliga|\bBL:|liga|league|pokal|\bcup\b|spieltag|\bmatch\b|sport/iu;

const MAX_SIDE_WORDS = 4;
/** The right side names an episode, not an opponent ("Folge 5", "Teil 2", "Episode 3"). */
export const EPISODE_SIDE = /^(?:folge|episode|ep|teil|staffel|season|part|pt|e|s)\.?\s*\d+/iu;

/** The title or description names itself a repeat. */
export function hasRepeatMarker(title: string, description: string | null | undefined): boolean {
    return (
        STRONG_MARKER.test(title) ||
        TITLE_ONLY_MARKER.test(title) ||
        (description ? STRONG_MARKER.test(description) : false)
    );
}

function wordCount(text: string): number {
    return text.split(/\s+/).filter(Boolean).length;
}

/**
 * The title is one fixture between two short sides ("Bayern - Dortmund", "Team
 * A vs Team B") in a sports context: the title or the genres mention football,
 * a league or cup, a matchday or "match", or the genres say sport. "Navy CIS -
 * Folge 5" and "Volle Kanne - Service täglich" are not fixtures.
 */
export function isMatchShapedTitle(title: string, genres?: string | null): boolean {
    if (!SPORT_CONTEXT.test(title) && !(genres && SPORT_CONTEXT.test(genres))) return false;
    const versus = title.split(/\s(?:vs\.?|gegen)\s/iu);
    const parts = versus.length === 2 ? versus : title.split(/\s[-–—]\s/u);
    if (parts.length < 2) return false;
    const right = parts[parts.length - 1].trim();
    // "Fußball: Bundesliga – Bayern": the part before a colon is a label, not a side.
    const left = parts.slice(0, -1).join(' ').split(':').pop()?.trim() ?? '';
    if (left === '' || right === '' || EPISODE_SIDE.test(right)) return false;
    return (
        wordCount(left) <= MAX_SIDE_WORDS &&
        wordCount(right) <= MAX_SIDE_WORDS &&
        /\p{L}/u.test(left) &&
        /\p{L}/u.test(right)
    );
}

/** Title folded for comparison: lower case, no accents, letters and digits only. */
export function normalizeGuideTitle(title: string): string {
    return title
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/ß/g, 'ss')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

/** The zone the guide is read in: the server's `TZ`, else Europe/Berlin (never the host default). */
function guideZone(timeZone?: string): string {
    const wanted = timeZone || process.env.TZ || 'Europe/Berlin';
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone: wanted });
        return wanted;
    } catch {
        return 'Europe/Berlin';
    }
}

/** Hour of day (0-23) of an instant in an explicit IANA zone (default: `TZ`, else Europe/Berlin). */
export function localHourOf(date: Date, timeZone?: string): number {
    const hour = new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        hourCycle: 'h23',
        timeZone: guideZone(timeZone),
    })
        .formatToParts(date)
        .find((p) => p.type === 'hour')?.value;
    return Number(hour ?? 0);
}

/** A match that starts in the night or the morning (02:00 to 11:59). */
export function isOddHourSlot(date: Date, timeZone?: string): boolean {
    const hour = localHourOf(date, timeZone);
    return hour >= 2 && hour < 12;
}

export interface GuideRepeatRow {
    readonly title: string;
    readonly description: string | null;
    readonly start_time: Date;
    readonly end_time?: Date;
    /** Genres of the programme, space-joined, when the feed has them. */
    readonly genres?: string | null;
}

export interface RepeatOptions {
    /** Earliest known start per normalized title, from beyond the rows (a cheap lookup). */
    readonly earliestByTitle?: ReadonlyMap<string, Date>;
    readonly timeZone?: string;
    /** The clock (ms), for "live now". Default: the current time. */
    readonly now?: number;
}

/** Titles worth looking up beyond the result set: only matches can use the lookup. */
export function titlesToLookUp(rows: readonly GuideRepeatRow[]): string[] {
    return [
        ...new Set(rows.filter((r) => isMatchShapedTitle(r.title, r.genres)).map((r) => r.title)),
    ];
}

/** For each row, whether it is probably a repeat. Same order as `rows`. */
export function detectRepeats(
    rows: readonly GuideRepeatRow[],
    options: RepeatOptions = {},
): boolean[] {
    const now = options.now ?? Date.now();
    // Every start per title within the rows.
    const starts = new Map<string, number[]>();
    for (const row of rows) {
        const key = normalizeGuideTitle(row.title);
        const list = starts.get(key) ?? [];
        list.push(row.start_time.getTime());
        starts.set(key, list);
    }
    return rows.map((row) => {
        if (hasRepeatMarker(row.title, row.description)) return true;
        // Recurrence and odd hours only mean something for a match.
        if (!isMatchShapedTitle(row.title, row.genres)) return false;
        const key = normalizeGuideTitle(row.title);
        const start = row.start_time.getTime();
        const known = starts.get(key) ?? [];
        const looked = options.earliestByTitle?.get(key)?.getTime();
        const earlierAiring =
            known.some((s) => s < start) || (looked !== undefined && looked < start);
        if (earlierAiring) return true;
        const live = row.end_time !== undefined && start <= now && now < row.end_time.getTime();
        if (live) return false;
        const otherAiring =
            known.some((s) => s !== start) || (looked !== undefined && looked !== start);
        return otherAiring && isOddHourSlot(row.start_time, options.timeZone);
    });
}

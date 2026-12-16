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
 * 1. the title or description says so (Wiederholung, Wdh, Re-Live,
 *    Aufzeichnung, Highlights, Záznam, Replica, "(R)", replay, repeat);
 * 2. the same title already aired earlier (earlier in the result set, or the
 *    caller's lookup of the earliest airing). A daily show or a series has one
 *    title for many different episodes, so this rule needs a second sign: the
 *    title is match-shaped ("X - Y", "X vs Y") or the earlier airing has the
 *    same description;
 * 3. a match-shaped title that starts between 02:00 and 12:00 local time (live
 *    matches are afternoon and evening; the morning and night slots replay them).
 *
 * Pure functions: no database, no clock. The tool supplies the data.
 *
 * @module server/assistant/assistant-tools/guide-repeats
 */

const MARKER = new RegExp(
    '(?<![\\p{L}\\p{N}])(?:wiederholung|wdh|re-?live|aufzeichnung|highlights|z[áa]znam|replica|replay|repeat)(?![\\p{L}\\p{N}])|\\(R\\)',
    'iu',
);

/** "X - Y", "X – Y", "X vs Y", "X v Y": one fixture between two sides. */
const MATCH_SHAPE = /\p{L}[^-–—]*\s(?:-|–|—|vs\.?|v)\s+\p{L}/iu;

/** The title or description names itself a repeat. */
export function hasRepeatMarker(title: string, description: string | null | undefined): boolean {
    return MARKER.test(title) || (description ? MARKER.test(description) : false);
}

/** The title looks like one fixture ("Bayern - Dortmund", "Team A vs Team B"). */
export function isMatchShapedTitle(title: string): boolean {
    return MATCH_SHAPE.test(title);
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

/** Hour of day (0-23) of an instant in a time zone (default: the server's own). */
export function localHourOf(date: Date, timeZone?: string): number {
    const hour = new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        hourCycle: 'h23',
        ...(timeZone ? { timeZone } : {}),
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
}

export interface RepeatOptions {
    /** Earliest known start per normalized title, from beyond the rows (a cheap lookup). */
    readonly earliestByTitle?: ReadonlyMap<string, Date>;
    readonly timeZone?: string;
}

/** Titles worth looking up beyond the result set: only match-shaped ones can use the lookup. */
export function titlesToLookUp(rows: readonly GuideRepeatRow[]): string[] {
    return [...new Set(rows.filter((r) => isMatchShapedTitle(r.title)).map((r) => r.title))];
}

/** For each row, whether it is probably a repeat. Same order as `rows`. */
export function detectRepeats(
    rows: readonly GuideRepeatRow[],
    options: RepeatOptions = {},
): boolean[] {
    // Earliest airing per title within the rows, with its description.
    const first = new Map<string, { start: number; description: string }>();
    for (const row of rows) {
        const key = normalizeGuideTitle(row.title);
        const start = row.start_time.getTime();
        const known = first.get(key);
        if (!known || start < known.start) {
            first.set(key, { start, description: normalizeGuideTitle(row.description ?? '') });
        }
    }
    return rows.map((row) => {
        if (hasRepeatMarker(row.title, row.description)) return true;
        const matchShaped = isMatchShapedTitle(row.title);
        if (matchShaped && isOddHourSlot(row.start_time, options.timeZone)) return true;
        const key = normalizeGuideTitle(row.title);
        const start = row.start_time.getTime();
        const earlier = first.get(key);
        if (earlier && earlier.start < start) {
            const description = normalizeGuideTitle(row.description ?? '');
            if (matchShaped || (description !== '' && description === earlier.description)) {
                return true;
            }
        }
        const looked = options.earliestByTitle?.get(key);
        return matchShaped && looked !== undefined && looked.getTime() < start;
    });
}

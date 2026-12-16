// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The calendar day of an instant in the server's own time zone (`process.env.TZ`,
 * Europe/Berlin on prod), the zone `localStamp` of the TV guide reads times in.
 * "Today" for a user at 00:30 is the new day, not the UTC day before it.
 *
 * @module server/utils/local-day
 */

/** `YYYY-MM-DD` of the instant in `timeZone` (default: `TZ`, else the host zone). */
export function localDay(date: Date, timeZone: string | undefined = process.env.TZ): string {
    const format = (zone: string | undefined): string =>
        new Intl.DateTimeFormat('en-CA', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            ...(zone ? { timeZone: zone } : {}),
        }).format(date);
    try {
        return format(timeZone || undefined);
    } catch {
        // An invalid TZ value: the host zone.
        return format(undefined);
    }
}

/** Midnight UTC of the local day: the form the release calendar takes its day range in. */
export function localDayAsUtcMidnight(date: Date, timeZone?: string): Date {
    return new Date(`${localDay(date, timeZone)}T00:00:00.000Z`);
}

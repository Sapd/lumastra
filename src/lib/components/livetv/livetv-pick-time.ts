// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The time line of a Live TV pick card: "Live now · 34'" for a match on now,
 * "Live now · until 21:00" for any other programme on now, "Starts 20:30 · in
 * 1 h 10 min" for one that is coming.
 */

import * as m from '$lib/paraglide/messages.js';

export interface PickTiming {
    start: string;
    end: string;
    /** A match: a running one shows its minute. */
    isMatch: boolean;
}

function clock(date: Date, locale: string, timeZone?: string): string {
    return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', timeZone });
}

export function pickTimeLabel(
    pick: PickTiming,
    now: number,
    locale: string,
    timeZone?: string,
): { live: boolean; text: string } {
    const start = new Date(pick.start);
    const end = new Date(pick.end);
    if (start.getTime() <= now && now < end.getTime()) {
        const minute = Math.max(1, Math.floor((now - start.getTime()) / 60_000));
        return {
            live: true,
            text: pick.isMatch
                ? m.livetv_picks_live_minute({ minute: String(minute) })
                : m.livetv_picks_live_until({ time: clock(end, locale, timeZone) }),
        };
    }
    const waitMin = Math.max(1, Math.round((start.getTime() - now) / 60_000));
    const wait =
        waitMin < 60
            ? m.livetv_picks_wait_minutes({ minutes: String(waitMin) })
            : waitMin % 60 === 0
              ? m.livetv_picks_wait_hours_only({ hours: String(waitMin / 60) })
              : m.livetv_picks_wait_hours({
                    hours: String(Math.floor(waitMin / 60)),
                    minutes: String(waitMin % 60),
                });
    return {
        live: false,
        text: m.livetv_picks_starts({ time: clock(start, locale, timeZone), wait }),
    };
}

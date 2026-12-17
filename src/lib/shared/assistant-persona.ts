// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The "moment" the homepage assistant box greets: time of day, a weekday
 * evening, the festive season. Pure, so the browser (which knows the user's
 * own clock and time zone, the server does not) and the tests share it.
 *
 * @module shared/assistant-persona
 */

export type PersonaSlot = 'morning' | 'lunch' | 'afternoon' | 'evening' | 'late';
export type PersonaSpecial = 'friday' | 'sunday' | 'christmas' | 'newyear';

export interface PersonaMoment {
    slot: PersonaSlot;
    /** Friday evening, Sunday afternoon, the festive season, the turn of the year. */
    specials: PersonaSpecial[];
    /** Christmas days, New Year's Eve and Day: only the special texts, no plain time-of-day ones. */
    strong: boolean;
    /** `YYYY-MM-DD` in the clock's own zone: the rotation changes with it. */
    day: string;
}

/** The moment of `date` in the zone `date`'s getters use (the browser's). */
export function personaMoment(date: Date): PersonaMoment {
    const hour = date.getHours();
    const weekday = date.getDay();
    const month = date.getMonth() + 1;
    const dom = date.getDate();
    const slot: PersonaSlot =
        hour < 5 || hour >= 23
            ? 'late'
            : hour < 11
              ? 'morning'
              : hour < 14
                ? 'lunch'
                : hour < 18
                  ? 'afternoon'
                  : 'evening';
    const specials: PersonaSpecial[] = [];
    if (weekday === 5 && hour >= 17 && hour < 23) specials.push('friday');
    if (weekday === 0 && hour >= 14 && hour < 23) specials.push('sunday');
    const strong =
        (month === 12 && ((dom >= 24 && dom <= 26) || dom === 31)) || (month === 1 && dom === 1);
    // Festive wording suits the afternoon and evening of an ordinary December day, not 8 a.m.
    const festiveHour = strong || hour >= 14;
    if (festiveHour && month === 12 && dom <= 26) specials.push('christmas');
    if (festiveHour && ((month === 12 && dom >= 27) || (month === 1 && dom <= 2))) {
        specials.push('newyear');
    }
    const day = `${date.getFullYear()}-${String(month).padStart(2, '0')}-${String(dom).padStart(2, '0')}`;
    return { slot, specials, strong, day };
}

/** FNV-1a: a small, stable hash; the rotation must not change between loads. */
export function hashSeed(text: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/** The variant for this user, this day and this kind of text: the same all day. */
export function pickIndex(seed: number, day: string, kind: string, count: number): number {
    return count <= 0 ? 0 : hashSeed(`${seed}|${day}|${kind}`) % count;
}

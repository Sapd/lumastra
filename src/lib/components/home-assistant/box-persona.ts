// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box's personality: a greeting, a placeholder line, a playful form of the
 * "continue" chip and one time-aware question. All from translated templates,
 * rotated by user and day (no model call). The server supplies a per-user seed
 * and the series; the user's own clock supplies the moment, so a cached chip
 * never freezes "good morning" into the evening.
 *
 * @module components/home-assistant/box-persona
 */

import * as m from '$lib/paraglide/messages.js';
import type { HomeChip } from '$lib/schemas/assistant-ui.js';
import {
    personaMoment,
    pickIndex,
    type PersonaMoment,
    type PersonaSlot,
    type PersonaSpecial,
} from '$lib/shared/assistant-persona.js';

type Template = (inputs: Record<string, string>, options?: { locale?: 'en' | 'de' }) => string;
type Locale = 'en' | 'de';

/** How many variants each pool has (the messages `home_assistant_persona_<kind>_<pool>_<n>`). */
export const LINE_VARIANTS = 6;
export const ASK_POOLS = { any: 6, late: 4, evening: 3, weekend: 3, holiday: 3 } as const;
type AskPool = keyof typeof ASK_POOLS;
type LineContext = PersonaSlot | PersonaSpecial;

function template(key: string): Template {
    return (m as unknown as Record<string, Template>)[key];
}

function say(t: Template, inputs: Record<string, string>, locale?: Locale): string {
    return locale ? t(inputs, { locale }) : t(inputs);
}

function variants(kind: 'line' | 'ask', pool: string, count: number): Template[] {
    return Array.from({ length: count }, (_, i) =>
        template(`home_assistant_persona_${kind}_${pool}_${i + 1}`),
    );
}

/** The pools of greeting lines that apply now: today's special ones, plus the time of day unless it is a big day. */
function linePools(moment: PersonaMoment): LineContext[] {
    return moment.strong && moment.specials.length > 0
        ? moment.specials
        : [moment.slot, ...moment.specials];
}

function askPools(moment: PersonaMoment): AskPool[] {
    const pools: AskPool[] = ['any'];
    if (moment.specials.includes('friday') || moment.specials.includes('sunday'))
        pools.push('weekend');
    if (moment.specials.includes('christmas') || moment.specials.includes('newyear'))
        pools.push('holiday');
    if (moment.slot === 'late') pools.push('late');
    if (moment.slot === 'evening') pools.push('evening');
    return pools;
}

export interface PersonaOptions {
    seed: number;
    moment: PersonaMoment;
    locale?: Locale;
}

/**
 * A greeting line: `offset` picks another one than the placeholder shows, from
 * the same pool of the day.
 */
export function personaLine(options: PersonaOptions, offset = 0): string {
    const all = linePools(options.moment).flatMap((pool) => variants('line', pool, LINE_VARIANTS));
    const index =
        (pickIndex(options.seed, options.moment.day, 'line', all.length) + offset) % all.length;
    return say(all[index], {}, options.locale);
}

/** The question that replaces "What should we watch?", or null at an ordinary time. */
export function personaMood(options: PersonaOptions): string | null {
    const { specials, slot, strong } = options.moment;
    // Friday and Sunday first, then a festive day, then the late hours, then a festive evening.
    const key =
        specials.find((s) => s === 'friday' || s === 'sunday') ??
        (strong ? specials[0] : undefined) ??
        (slot === 'late' ? 'late' : undefined) ??
        specials[0] ??
        null;
    return key ? say(template(`home_assistant_persona_mood_${key}`), {}, options.locale) : null;
}

/** "How about a bit of X? · S3E4", or the plain "Continue X · S3E4" on some days. */
export function proposalText(
    chip: Extract<HomeChip, { kind: 'resolved' }>,
    options: PersonaOptions,
): string {
    const proposal = chip.proposal;
    if (!proposal) return chip.text;
    const all = askPools(options.moment).flatMap((pool) => variants('ask', pool, ASK_POOLS[pool]));
    // Slot 0 is the plain chip, so the playful forms do not take over completely.
    const index = pickIndex(options.seed, options.moment.day, 'ask', all.length + 1);
    if (index === 0) return chip.text;
    const ask = say(all[index - 1], { title: proposal.title }, options.locale);
    return proposal.episode ? `${ask} · ${proposal.episode}` : ask;
}

export interface PersonalChips {
    chips: HomeChip[];
    /** The placeholder line; the panel greeting is `greeting`. */
    placeholder: string;
    greeting: string;
}

/**
 * The chips with the personality applied (the continue chip's wording, the
 * time-aware question in place of "What should we watch?"), plus the two lines.
 */
export function personalise(
    chips: readonly HomeChip[],
    seed: number,
    now: Date,
    locale?: Locale,
): PersonalChips {
    const options: PersonaOptions = { seed, moment: personaMoment(now), locale };
    const mood = personaMood(options);
    const out = chips.map((chip): HomeChip => {
        if (chip.kind === 'resolved' && chip.proposal) {
            return { ...chip, text: proposalText(chip, options) };
        }
        if (mood && chip.kind === 'fixed' && chip.key === 'what_to_watch') {
            return { kind: 'ai', text: mood };
        }
        return chip;
    });
    return { chips: out, placeholder: personaLine(options), greeting: personaLine(options, 1) };
}

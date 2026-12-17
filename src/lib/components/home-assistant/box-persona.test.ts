// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Example titles are invented. */
import { describe, it, expect } from 'vitest';
import type { HomeChip } from '$lib/schemas/assistant-ui.js';
import { hashSeed, personaMoment } from '$lib/shared/assistant-persona.js';
import { ASK_POOLS, LINE_VARIANTS, personalise, personaLine, proposalText } from './box-persona.js';

const at = (y: number, mo: number, d: number, h = 12) => new Date(y, mo - 1, d, h);
const SEED = hashSeed('user-1');

const cont: Extract<HomeChip, { kind: 'resolved' }> = {
    kind: 'resolved',
    text: 'Continue The Long Harbour · S3E4',
    answer: 'You are at S3E4.',
    ui: [],
    proposal: { title: 'The Long Harbour', episode: 'S3E4' },
};
const chips: HomeChip[] = [
    cont,
    { kind: 'fixed', key: 'what_to_watch' },
    { kind: 'fixed', key: 'surprise_me' },
];

const LOCALES = ['en', 'de'] as const;
const POOLS = [
    'morning',
    'lunch',
    'afternoon',
    'evening',
    'late',
    'friday',
    'sunday',
    'christmas',
    'newyear',
] as const;

describe('persona texts', () => {
    it.each(LOCALES)('every greeting variant exists and is filled in (%s)', (locale) => {
        // A moment per pool; every variant of it is reached through different seeds.
        const moments = [
            at(2026, 3, 4, 8),
            at(2026, 3, 4, 12),
            at(2026, 3, 4, 15),
            at(2026, 3, 4, 20),
            at(2026, 3, 4, 1),
            at(2026, 3, 6, 20),
            at(2026, 3, 8, 15),
            at(2026, 12, 25, 12),
            at(2026, 12, 31, 12),
        ];
        expect(moments).toHaveLength(POOLS.length);
        for (const now of moments) {
            const seen = new Set<string>();
            for (let seed = 0; seed < 400; seed++) {
                const line = personaLine({ seed, moment: personaMoment(now), locale });
                expect(line.length).toBeGreaterThan(3);
                expect(line).not.toContain('home_assistant_persona');
                seen.add(line);
            }
            expect(seen.size).toBeGreaterThanOrEqual(LINE_VARIANTS);
        }
    });

    it.each(LOCALES)('every proposal variant carries the title (%s)', (locale) => {
        const moments = [
            at(2026, 12, 18, 21),
            at(2026, 3, 4, 1),
            at(2026, 3, 8, 15),
            at(2026, 12, 31, 12),
        ];
        const seen = new Set<string>();
        for (const now of moments) {
            for (let seed = 0; seed < 400; seed++) {
                const text = proposalText(cont, { seed, moment: personaMoment(now), locale });
                if (text === cont.text) continue;
                expect(text).toContain('The Long Harbour');
                expect(text.endsWith(' · S3E4')).toBe(true);
                seen.add(text);
            }
        }
        // any (6) + late (4) + evening (3) + weekend (3) + holiday (3), minus those seen only elsewhere.
        const total = Object.values(ASK_POOLS).reduce((a, b) => a + b, 0);
        expect(seen.size).toBe(total);
    });
});

describe('personalise', () => {
    it('is the same all day for one user and moves on the next day', () => {
        const a = personalise(chips, SEED, at(2026, 12, 18, 9), 'en');
        const b = personalise(chips, SEED, at(2026, 12, 18, 9), 'en');
        expect(b).toEqual(a);
        const texts = new Set(
            Array.from(
                { length: 10 },
                (_, i) => personalise(chips, SEED, at(2026, 12, 8 + i, 9), 'en').placeholder,
            ),
        );
        expect(texts.size).toBeGreaterThan(2);
    });

    it('never offers the same line as placeholder and greeting', () => {
        for (let seed = 0; seed < 50; seed++) {
            const p = personalise(chips, seed, at(2026, 12, 18, 21), 'en');
            expect(p.greeting).not.toBe(p.placeholder);
        }
    });

    it('rewords the continue chip instead of adding a second one for the series', () => {
        for (let day = 1; day <= 28; day++) {
            const out = personalise(chips, SEED, at(2026, 3, day, 20), 'en').chips;
            expect(out).toHaveLength(chips.length);
            const forSeries = out.filter(
                (c) => c.kind === 'resolved' && /Long Harbour/.test(c.text),
            );
            expect(forSeries).toHaveLength(1);
            // Still the same answer and card: a click does what it did.
            expect(out[0]).toMatchObject({ kind: 'resolved', answer: cont.answer, ui: cont.ui });
            expect((out[0] as { text: string }).text).toMatch(/S3E4$/);
        }
    });

    it('leaves a continue chip without a proposal alone', () => {
        const plain = { ...cont, proposal: undefined };
        expect(personalise([plain], SEED, at(2026, 3, 4, 20), 'en').chips[0]).toEqual(plain);
    });

    it('words the greeting by the moment', () => {
        const morning = personalise(chips, SEED, at(2026, 3, 4, 8), 'en');
        const night = personalise(chips, SEED, at(2026, 3, 4, 1), 'en');
        expect(morning.placeholder).not.toBe(night.placeholder);
        const xmas = new Set(
            Array.from(
                { length: 40 },
                (_, seed) => personalise(chips, seed, at(2026, 12, 25, 12), 'en').placeholder,
            ),
        );
        // Only festive lines on a big day.
        expect(
            [...xmas].every((line) =>
                /Christmas|festive|candle|Candles|chocolate|season|cosy|Cosy/i.test(line),
            ),
        ).toBe(true);
    });

    it('turns "What should we watch?" into a time-aware question, in the moments that have one', () => {
        const fri = personalise(chips, SEED, at(2026, 3, 6, 20), 'en').chips[1];
        expect(fri).toEqual({ kind: 'ai', text: 'Friday movie night: suggest a film' });
        expect(personalise(chips, SEED, at(2026, 3, 4, 1), 'en').chips[1]).toEqual({
            kind: 'ai',
            text: 'Late night: suggest something short',
        });
        expect(personalise(chips, SEED, at(2026, 3, 4, 9), 'en').chips[1]).toEqual(chips[1]);
        // Surprise me stays.
        expect(personalise(chips, SEED, at(2026, 3, 6, 20), 'en').chips[2]).toEqual(chips[2]);
    });

    it('keeps festive questions for the evening of an ordinary December day and for the big days', () => {
        const moodAt = (d: Date) =>
            (personalise(chips, SEED, d, 'en').chips[1] as { text?: string }).text;
        expect(moodAt(at(2026, 12, 16, 9))).toBeUndefined();
        expect(moodAt(at(2026, 12, 16, 20))).toBe('Suggest something festive to watch');
        expect(moodAt(at(2026, 12, 25, 9))).toBe('Suggest something festive to watch');
        // The late hours of a December night are still "something short".
        expect(moodAt(at(2026, 12, 16, 1))).toBe('Late night: suggest something short');
        // On Christmas night the festive one wins.
        expect(moodAt(at(2026, 12, 25, 1))).toBe('Suggest something festive to watch');
    });

    it('speaks German', () => {
        const fri = personalise(chips, SEED, at(2026, 3, 6, 20), 'de');
        expect(fri.chips[1]).toEqual({
            kind: 'ai',
            text: 'Filmabend am Freitag: Schlag mir einen Film vor',
        });
        const asks = new Set(
            Array.from(
                { length: 200 },
                (_, seed) =>
                    (
                        personalise(chips, seed, at(2026, 3, 4, 20), 'de').chips[0] as {
                            text: string;
                        }
                    ).text,
            ),
        );
        expect([...asks].some((t) => t.startsWith("Wie wär's mit etwas The Long Harbour?"))).toBe(
            true,
        );
        expect([...asks].some((t) => t.startsWith('Feierabend-Folge The Long Harbour?'))).toBe(
            true,
        );
    });
});

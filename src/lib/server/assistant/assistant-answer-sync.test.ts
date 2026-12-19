// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
import {
    alignCountWithCards,
    answerKind,
    deriveFollowups,
    withDerivedFollowups,
} from './assistant-answer-sync.js';

const card = (title: string, extra: Partial<RecommendedMovie> = {}): RecommendedMovie =>
    ({ title, mediaType: 'movie', genres: [], externalIds: {}, ...extra }) as RecommendedMovie;

describe('alignCountWithCards', () => {
    it('rewrites a count that claims more cards than are shown', () => {
        expect(alignCountWithCards('Here are 8 cosy picks for tonight:', 3)).toBe(
            'Here are 3 cosy picks for tonight:',
        );
        expect(alignCountWithCards('I found eight great movies.', 2)).toBe(
            'I found 2 great movies.',
        );
    });

    it('drops the number when one card or none is left', () => {
        expect(alignCountWithCards('Here are 8 cosy picks for tonight:', 1)).toBe(
            'Here are cosy picks for tonight:',
        );
        expect(alignCountWithCards('Here are 8 cosy picks.', 0)).toBe('Here are cosy picks.');
    });

    it('fixes the German wording too', () => {
        expect(alignCountWithCards('Hier sind 8 passende Filme für dich.', 2)).toBe(
            'Hier sind 2 passende Filme für dich.',
        );
        expect(alignCountWithCards('Ich habe acht gemütliche Serien gefunden.', 1)).toBe(
            'Ich habe gemütliche Serien gefunden.',
        );
        expect(alignCountWithCards('Hier sind 8 passende Tipps', 3)).toBe(
            'Hier sind 3 passende Tipps',
        );
    });

    it('leaves counts that match, are lower, or count something else', () => {
        expect(alignCountWithCards('Here are 3 cosy picks.', 3)).toBe('Here are 3 cosy picks.');
        expect(alignCountWithCards('Here are 2 picks.', 5)).toBe('Here are 2 picks.');
        expect(alignCountWithCards('There are 8 episodes left in season 2.', 1)).toBe(
            'There are 8 episodes left in season 2.',
        );
    });

    it('keeps a count that its own list backs up', () => {
        const text = 'Here are 3 picks:\n- Harbour Lights\n- Quiet Tide\n- Paper Moon';
        expect(alignCountWithCards(text, 1)).toBe(text);
    });
});

describe('answerKind', () => {
    it('tells recommendations, series and calendar answers apart', () => {
        expect(answerKind([card('Harbour Lights')], ['find_media'])).toBe('recommendations');
        expect(answerKind([], ['series_progress'])).toBe('series');
        expect(
            answerKind(
                [card('Long Harbour', { episode: { seriesTitle: 'Long Harbour' } as never })],
                [],
            ),
        ).toBe('series');
        expect(answerKind([], ['get_upcoming_releases'])).toBe('calendar');
        expect(answerKind([], [])).toBe('other');
    });
});

describe('deriveFollowups', () => {
    it('after recommendations: shorter, lighter, play and more like the first title', () => {
        const chips = deriveFollowups({
            language: 'en',
            cards: [card('Harbour Lights'), card('Quiet Tide')],
            toolNames: ['find_media'],
        });
        expect(chips).toEqual([
            'Shorter ones',
            'Something animated',
            'Play Harbour Lights',
            'More like Harbour Lights',
        ]);
    });

    it('offers "lighter" instead of "animated" when the picks already are animated', () => {
        const chips = deriveFollowups({
            language: 'en',
            cards: [card('Paper Moon', { genres: ['Animation'] })],
            toolNames: [],
        });
        expect(chips).toContain('Something lighter');
        expect(chips).not.toContain('Something animated');
    });

    it('after a series answer: where was I and the next episode', () => {
        const chips = deriveFollowups({
            language: 'en',
            cards: [],
            toolNames: ['series_progress'],
        });
        expect(chips).toEqual(['Where was I?', 'Next episode']);
    });

    it('after a calendar answer: next week', () => {
        expect(
            deriveFollowups({ language: 'en', cards: [], toolNames: ['get_upcoming_releases'] }),
        ).toEqual(['Remind me what’s new next week']);
    });

    it('writes German for German users', () => {
        const chips = deriveFollowups({
            language: 'de',
            cards: [card('Harbour Lights')],
            toolNames: [],
        });
        expect(chips).toEqual([
            'Kürzere bitte',
            'Etwas Animiertes',
            'Harbour Lights abspielen',
            'Mehr wie Harbour Lights',
        ]);
    });

    it('never repeats the opening chips or a question already asked', () => {
        const opening = ['what should we watch?', 'surprise me', 'request something'];
        const chips = deriveFollowups({
            language: 'en',
            cards: [card('Harbour Lights')],
            toolNames: [],
            asked: ['Shorter ones'],
        });
        for (const chip of chips) expect(opening).not.toContain(chip.toLowerCase());
        expect(chips).not.toContain('Shorter ones');
    });

    it('drops only the chip whose title does not fit', () => {
        const chips = deriveFollowups({
            language: 'en',
            cards: [card('A '.repeat(40).trim())],
            toolNames: [],
        });
        expect(chips).toEqual(['Shorter ones', 'Something animated']);
        const markup = deriveFollowups({
            language: 'en',
            cards: [card('<b>x</b>')],
            toolNames: [],
        });
        expect(markup).toEqual(['Shorter ones', 'Something animated']);
    });
});

describe('withDerivedFollowups', () => {
    const args = { language: 'en' as const, cards: [card('Harbour Lights')], toolNames: [] };

    it('prefers the follow-ups the model proposed', () => {
        const blocks = [{ type: 'followups' as const, chips: ['Something with boats?'] }];
        expect(withDerivedFollowups(blocks, args)).toBe(blocks);
    });

    it('appends derived follow-ups after the cards when the model proposed none', () => {
        const blocks = [
            {
                type: 'cards' as const,
                layout: 'carousel' as const,
                items: [card('Harbour Lights')],
            },
        ];
        const out = withDerivedFollowups(blocks, args);
        expect(out).toHaveLength(2);
        expect(out[1].type).toBe('followups');
    });

    it('adds nothing when there is nothing to say about the answer', () => {
        expect(withDerivedFollowups([], { language: 'en', cards: [], toolNames: [] })).toEqual([]);
    });
});

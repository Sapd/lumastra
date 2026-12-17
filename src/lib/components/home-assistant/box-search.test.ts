// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { SearchResultItem } from '$lib/api/content';
import {
    QUICK_CACHE_TTL_MS,
    QUICK_PASSES_PER_MINUTE,
    QuickAnswerCache,
    QuickPassBudget,
    hasTitleMatch,
    instantQuestions,
    looksLikeQuestion,
    shouldAutoAsk,
} from './box-search';

function item(title: string, type: SearchResultItem['type'] = 'series'): SearchResultItem {
    return { id: title, type, ids: {}, title } as SearchResultItem;
}

describe('looksLikeQuestion', () => {
    it.each([
        'wann läuft die Tagesschau',
        'Wer spielt in Dexter mit',
        'what should we watch',
        'dexter?',
        'Gibt es neue Folgen',
    ])('%s is a question', (text) => {
        expect(looksLikeQuestion(text)).toBe(true);
    });

    it.each(['Dexter', 'Stromberg', 'Tears of Steel', 'Wolf of Wall Street'])(
        '%s is a title',
        (text) => {
            expect(looksLikeQuestion(text)).toBe(false);
        },
    );
});

describe('hasTitleMatch', () => {
    it('matches the exact title, case and spacing aside', () => {
        expect(hasTitleMatch('  dexter ', [item('Dexter')])).toBe(true);
    });

    it('matches a title being typed (one or two words)', () => {
        expect(hasTitleMatch('strom', [item('Stromberg')])).toBe(true);
    });

    it('matches the stored alternative title', () => {
        const row = { ...item('The Office'), matchedTitle: 'Das Büro' } as SearchResultItem;
        expect(hasTitleMatch('das büro', [row])).toBe(true);
    });

    it('does not match a title that only contains the words', () => {
        expect(hasTitleMatch('office', [item('The Office')])).toBe(false);
    });
});

describe('shouldAutoAsk', () => {
    it('never asks for very short text', () => {
        expect(shouldAutoAsk('wer', [])).toBe(false);
    });

    it('asks for three or more words even when a title matches', () => {
        expect(shouldAutoAsk('Tears of Steel', [item('Tears of Steel', 'movie')])).toBe(true);
    });

    it('asks for a question', () => {
        expect(shouldAutoAsk('wann Bundesliga', null)).toBe(true);
    });

    it('does not ask for a title the results show', () => {
        expect(shouldAutoAsk('Dexter', [item('Dexter')])).toBe(false);
    });

    it('asks when nothing in the library matches the title', () => {
        expect(shouldAutoAsk('Breaking Bad', [item('Bad Sisters')])).toBe(true);
    });

    it('waits for the results before deciding on a bare title', () => {
        expect(shouldAutoAsk('Dexter', null)).toBe(false);
    });
});

describe('instantQuestions', () => {
    it('offers series questions about the top series', () => {
        const questions = instantQuestions([item('Dexter')]);
        expect(questions).toHaveLength(3);
        expect(questions.every((q) => q.includes('Dexter'))).toBe(true);
    });

    it('skips results it has no questions for', () => {
        const questions = instantQuestions([item('Song', 'track'), item('Up', 'movie')]);
        expect(questions).toHaveLength(2);
        expect(questions[0]).toContain('Up');
    });

    it('asks about a channel', () => {
        expect(instantQuestions([item('ZDF', 'tvchannel')])).toHaveLength(1);
    });

    it('offers nothing without a fitting result', () => {
        expect(instantQuestions([item('Song', 'track')])).toEqual([]);
    });
});

describe('QuickAnswerCache', () => {
    it('returns an answer for the same text, normalised', () => {
        const cache = new QuickAnswerCache(() => 0);
        cache.set('Wann läuft  Dexter', { text: 'a', recommendedMovies: [] });
        expect(cache.get(' wann läuft dexter')?.text).toBe('a');
    });

    it('forgets an answer after the TTL', () => {
        let now = 0;
        const cache = new QuickAnswerCache(() => now);
        cache.set('x', { text: 'a', recommendedMovies: [] });
        now = QUICK_CACHE_TTL_MS + 1;
        expect(cache.get('x')).toBeUndefined();
    });

    it('keeps at most 30 answers, dropping the oldest', () => {
        const cache = new QuickAnswerCache(() => 0);
        for (let i = 0; i < 31; i++) cache.set(`q${i}`, { text: `${i}`, recommendedMovies: [] });
        expect(cache.get('q0')).toBeUndefined();
        expect(cache.get('q30')?.text).toBe('30');
    });
});

describe('QuickPassBudget', () => {
    it('allows a few passes a minute, then again once the minute has passed', () => {
        let now = 0;
        const budget = new QuickPassBudget(() => now);
        for (let i = 0; i < QUICK_PASSES_PER_MINUTE; i++) expect(budget.take()).toBe(true);
        expect(budget.take()).toBe(false);
        now = 60_000;
        expect(budget.take()).toBe(true);
    });
});

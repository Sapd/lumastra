// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** The answer language: configured locale, the other-language exception, the fallback text. */
import { describe, expect, it } from 'vitest';
import {
    detectMessageLanguage,
    fallbackAnswerText,
    languageDirective,
    resolveAnswerLanguage,
    toAnswerLanguage,
} from './assistant-language.js';

describe('detectMessageLanguage', () => {
    it.each([
        'Zeig mir bitte Filme mit viel Action',
        'Wann läuft das Spiel von Bayern heute Abend?',
        'Gibt es noch eine Serie wie die hier?',
    ])('German: %s', (text) => {
        expect(detectMessageLanguage(text)).toBe('de');
    });

    it.each([
        'What should I watch tonight?',
        'Show me some movies with a lighthouse',
        'Do we have anything like this?',
    ])('English: %s', (text) => {
        expect(detectMessageLanguage(text)).toBe('en');
    });

    it.each(['Stromberg', 'Dune', '', 'Breaking Bad Staffel 3', 'ok', 'Alien'])(
        'unsure: "%s"',
        (text) => {
            expect(detectMessageLanguage(text)).toBeNull();
        },
    );

    it('is unsure when both languages speak equally', () => {
        expect(detectMessageLanguage('the und der and')).toBeNull();
    });
});

describe('toAnswerLanguage', () => {
    it('reads supported locale tags only', () => {
        expect(toAnswerLanguage('de')).toBe('de');
        expect(toAnswerLanguage('de-AT')).toBe('de');
        expect(toAnswerLanguage('EN')).toBe('en');
        expect(toAnswerLanguage('fr')).toBeUndefined();
        expect(toAnswerLanguage(undefined)).toBeUndefined();
    });
});

describe('titles do not decide the language', () => {
    const HIMYM = 'Wo war ich bei How I Met Your Mother?';
    const LOTR = 'Wo war ich bei The Lord of the Rings: The Return of the King';

    it('detects German around an English title', () => {
        expect(detectMessageLanguage(HIMYM)).toBe('de');
        expect(detectMessageLanguage(LOTR)).toBe('de');
    });

    it.each(['en', 'de'])('answers German for both examples with UI locale %s', (locale) => {
        expect(resolveAnswerLanguage(locale, HIMYM)).toBe('de');
        expect(resolveAnswerLanguage(locale, LOTR)).toBe('de');
    });

    it('still detects English around a title, and German around a title', () => {
        expect(resolveAnswerLanguage('de', "What's next for me in Dexter: Resurrection?")).toBe(
            'en',
        );
        expect(resolveAnswerLanguage('en', 'Ich mochte Apothecary Diaries, was noch?')).toBe('de');
    });

    it('ignores quoted text', () => {
        expect(detectMessageLanguage('Wo war ich bei "the and of with from"?')).toBe('de');
        expect(detectMessageLanguage('Show me "Zeig mir die Filme" please')).toBe('en');
    });

    it('keeps the configured locale on a tie or no signal', () => {
        expect(resolveAnswerLanguage('de', 'How I Met Your Mother')).toBe('de');
        expect(resolveAnswerLanguage('en', 'Die Hard und the rest')).toBe('en');
    });
});

describe('resolveAnswerLanguage', () => {
    it('answers in the configured language when the message gives no clear signal', () => {
        expect(resolveAnswerLanguage('en', 'Stromberg')).toBe('en');
        expect(resolveAnswerLanguage('de', 'Dune')).toBe('de');
    });

    it('answers in the configured language when the message agrees', () => {
        expect(resolveAnswerLanguage('de', 'Zeig mir bitte etwas Neues')).toBe('de');
    });

    it('lets a clearly German message win over an English UI (and the reverse)', () => {
        expect(resolveAnswerLanguage('en', 'Zeig mir bitte etwas Neues')).toBe('de');
        expect(resolveAnswerLanguage('de', 'What should I watch tonight?')).toBe('en');
    });

    it('falls back to the message when no supported locale is configured', () => {
        expect(resolveAnswerLanguage('fr', 'What should I watch tonight?')).toBe('en');
        expect(resolveAnswerLanguage(undefined, 'Stromberg')).toBeUndefined();
    });
});

describe('languageDirective', () => {
    it('names the language', () => {
        expect(languageDirective('de')).toBe('Answer in German.');
        expect(languageDirective('en')).toBe('Answer in English.');
    });
});

describe('fallbackAnswerText', () => {
    it('is localized and never says Sorry', () => {
        expect(fallbackAnswerText('de')).toMatch(/Versuch es/);
        expect(fallbackAnswerText('en')).toMatch(/try again/);
        expect(fallbackAnswerText(undefined)).toBe(fallbackAnswerText('en'));
        for (const lang of ['de', 'en'] as const) {
            expect(fallbackAnswerText(lang)).not.toMatch(/sorry|entschuldig/i);
        }
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Which language the assistant answers in.
 *
 * The user's language is the UI locale (`getLocale()`: the PARAGLIDE_LOCALE
 * cookie or the browser language). A model that is only told "answer in the
 * language of the message" followed whatever it saw first, and answered a
 * user who had asked in English in German. So the configured language wins,
 * with one exception: a message that is clearly written in the other supported
 * language is answered in that language. When the heuristic is unsure, the
 * configured language stays.
 *
 * The directive goes next to the user's message (per-request context), never
 * into the static system prompt, so the prompt cache stays valid.
 *
 * @module server/assistant/assistant-language
 */

export type AnswerLanguage = 'en' | 'de';

/** Function words that are German and not (also) English. */
const GERMAN_WORDS = new Set(
    (
        'ich du er sie wir ihr mir mich dir dich uns euch mein meine meinen dein deine ' +
        'der das dem den des ein eine einen einem einer und oder aber nicht kein keine ' +
        'ist sind bin bist habe hast hat haben habt kann kannst koennen können muss soll ' +
        'mit von zu zum zur bei nach aus auf für fuer über ueber um bis ' +
        'wie wo wer wann warum wieso welche welcher welches wieviel ' +
        'gibt gibts zeig zeige zeigt suche suchen finde finden empfiehl empfehle ' +
        'bitte danke heute morgen gestern abend jetzt noch auch schon nur sehr mal ' +
        'gerne gern lieber etwas nichts alle alles dieser diese dieses filme serie serien ' +
        "läuft laeuft kommt gibt's"
    ).split(' '),
);

/** Function words that are English and not (also) German. */
const ENGLISH_WORDS = new Set(
    (
        'the and or but not is are were be been have has had do does did can could ' +
        'would should i you he she we they me my your our their him her us them it its ' +
        'this that these those what which who whom where when why how ' +
        'with from for of to into about at by on ' +
        'show find any some there here please thanks tonight today tomorrow yesterday now ' +
        'movie movies series shows watch recommend suggest looking want need like ' +
        'something anything everything more less most very just also still already'
    ).split(' '),
);

function words(text: string): string[] {
    return text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
}

/**
 * The language a message is clearly written in, or null when unsure: at least
 * two function words of one language and strictly more than of the other.
 */
export function detectMessageLanguage(text: string): AnswerLanguage | null {
    let de = 0;
    let en = 0;
    for (const word of words(text)) {
        if (GERMAN_WORDS.has(word)) de++;
        if (ENGLISH_WORDS.has(word)) en++;
    }
    if (de >= 2 && de > en) return 'de';
    if (en >= 2 && en > de) return 'en';
    return null;
}

/** A supported language from a locale tag ("de", "de-AT", "EN"), else undefined. */
export function toAnswerLanguage(locale: string | undefined): AnswerLanguage | undefined {
    const base = locale?.trim().toLowerCase().split(/[-_]/)[0];
    return base === 'de' || base === 'en' ? base : undefined;
}

/**
 * The language to answer in: the configured locale, unless the message is
 * clearly in the other supported language. Undefined when no supported locale
 * is configured and the message gives no clear signal (the model then follows
 * the message, as before).
 */
export function resolveAnswerLanguage(
    locale: string | undefined,
    message: string,
): AnswerLanguage | undefined {
    const configured = toAnswerLanguage(locale);
    const detected = detectMessageLanguage(message);
    if (!configured) return detected ?? undefined;
    return detected ?? configured;
}

const NAMES: Record<AnswerLanguage, string> = { en: 'English', de: 'German' };

/** The per-request line for the context block: "Answer in German." */
export function languageDirective(language: AnswerLanguage): string {
    return `Answer in ${NAMES[language]}.`;
}

const FALLBACK_TEXT: Record<AnswerLanguage, string> = {
    en: "I couldn't come up with an answer this time. Please try again, or ask it a bit differently.",
    de: 'Dazu ist mir gerade keine Antwort eingefallen. Versuch es bitte noch einmal oder frag etwas anders.',
};

/** What the user sees when the model produced no text at all. */
export function fallbackAnswerText(language: AnswerLanguage | undefined): string {
    return FALLBACK_TEXT[language ?? 'en'];
}

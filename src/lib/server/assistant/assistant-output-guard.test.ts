// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import {
    dropEnglishSentences,
    dropInternalSentences,
    findIssues,
    guardAnswer,
    REPAIR_FENCE_TAG,
    removeForeignScript,
    repairInstruction,
    stripInvisible,
    swapEnglishWords,
} from './assistant-output-guard.js';

describe('stripInvisible', () => {
    it('removes soft hyphens and zero-width characters', () => {
        expect(stripInvisible('Biblio\u00ADthek\u200B ok\uFEFF')).toBe('Bibliothek ok');
    });
});

describe('findIssues', () => {
    it.each([
        ['Du kannst weiter系列 schauen.', 'foreign-script'],
        ['Das ist 可直接 abspielbar.', 'foreign-script'],
        ['Das ist ein Фильм für dich.', 'foreign-script'],
        ['Das ist ungewatchte, yet nicht gesehen.', 'english-in-german'],
        ['Das wäre much gezielter.', 'english-in-german'],
        ['Es seems passend.', 'english-in-german'],
        ['Weitere Folgen gibt es currently nicht.', 'english-in-german'],
        ['Du bist schon already da.', 'english-in-german'],
        ['Das läuft right now im Fernsehen.', 'english-in-german'],
        ['Du bist bei Dusk Atlas at Season 1, Episode 5.', 'english-in-german'],
        ['Das geht über diese Known-Facts hinaus.', 'english-in-german'],
        ['Der Similarity-Suchlauf lief hier über gemeinsame Genres.', 'internal-wording'],
        ['Die Similarity-Suche fiel auf Stichwortsuche zurück.', 'internal-wording'],
        [
            'Die Details zur Serie selbst konnte ich gerade nicht abrufen, aber deine Position steht so in deiner Übersicht.',
            'internal-wording',
        ],
        ['Die Suche ergab keinen passenden Titel.', 'internal-wording'],
        ['Dafür nehme ich das Tool für Serien.', 'internal-wording'],
        ['Die Ähnlichkeitssuche liefert gemeinsame Genres.', 'internal-wording'],
        ['Hier greift der Fallback auf die Übersicht.', 'internal-wording'],
        ['Der Mood-Krimi-/Wüsten-Filter lief leider nicht mit.', 'internal-wording'],
        ['Die Suche lieferte nichts Passendes.', 'internal-wording'],
    ])('flags %s', (text, issue) => {
        expect(findIssues(text, 'de')).toContain(issue);
    });

    it('flags internal wording in English too', () => {
        expect(findIssues('The similarity search fell back to keyword matching.', 'en')).toContain(
            'internal-wording',
        );
        expect(findIssues('FOX (via addon) has it.', 'en')).toContain('internal-wording');
        expect(findIssues('The mood filter failed, so these are top rated.', 'en')).toContain(
            'internal-wording',
        );
    });

    it('leaves link titles, quoted titles and clean German alone', () => {
        expect(findIssues('Probier [パラサイト](ref:a1) oder „Таксист“ heute.', 'de')).toEqual([]);
        expect(findIssues('Ich empfehle [The Menu](ref:x) für dich.', 'de')).toEqual([]);
        expect(findIssues('Heute Abend läuft nichts Neues.', 'de')).toEqual([]);
    });

    it('does not flag a normal German answer about progress', () => {
        expect(
            findIssues('Deine Position steht in der Übersicht: Folge 3 von Long Harbour.', 'de'),
        ).toEqual([]);
    });

    it('allows the user script when the user wrote in it', () => {
        expect(findIssues('パラサイト は良い映画です', 'en', 'パラサイトを探して')).toEqual([]);
    });
});

describe('removeForeignScript', () => {
    it('cuts the fragment outside links and tidies spaces', () => {
        expect(removeForeignScript('Du kannst weiter 系列 schauen, [系列](ref:1) ok.')).toBe(
            'Du kannst weiter schauen, [系列](ref:1) ok.',
        );
    });
});

describe('guardAnswer', () => {
    const text = 'Schau [Fenwick](ref:a) weiter系列 an.';

    it('uses the repair when it keeps the links and is clean', async () => {
        const repair = vi.fn().mockResolvedValue('Schau [Fenwick](ref:a) weiter an.');
        const r = await guardAnswer({ text, language: 'de', repair });
        expect(r).toMatchObject({ text: 'Schau [Fenwick](ref:a) weiter an.', repaired: true });
        expect(repair).toHaveBeenCalledTimes(1);
    });

    it('ignores a repair that drops a link and cuts the fragment instead', async () => {
        const repair = vi.fn().mockResolvedValue('Schau weiter an.');
        const r = await guardAnswer({ text, language: 'de', repair });
        expect(r.repaired).toBe(false);
        expect(r.stripped).toBe(true);
        expect(r.text).toBe('Schau [Fenwick](ref:a) weiter an.');
    });

    it('cuts the fragment when the repair throws', async () => {
        const repair = vi.fn().mockRejectedValue(new Error('down'));
        const r = await guardAnswer({ text, language: 'de', repair });
        expect(r.stripped).toBe(true);
    });

    it('does not call the repair for a clean answer', async () => {
        const repair = vi.fn();
        const r = await guardAnswer({ text: 'Alles gut.\u00AD', language: 'de', repair });
        expect(r.text).toBe('Alles gut.');
        expect(repair).not.toHaveBeenCalled();
    });
});

describe('internal wording the repair could not remove', () => {
    const LEAK =
        'Eine echte Similarity-Suche ist hier nicht sauber möglich. ' +
        'Am nächsten kommt [Lantern Pharmacy Nine](ref:1:series): Fachwissen rettet Leben. ' +
        'Dazu passt [Ashgrove](ref:2:series).';

    it('flags English filler like "Closest Matches" in German', () => {
        expect(findIssues('Die Closest Matches sind diese hier.', 'de')).toContain(
            'english-in-german',
        );
    });

    it('drops only the sentences that carry it and keeps every link', () => {
        const out = dropInternalSentences(LEAK);
        expect(out).toBe(
            'Am nächsten kommt [Lantern Pharmacy Nine](ref:1:series): Fachwissen rettet Leben. Dazu passt [Ashgrove](ref:2:series).',
        );
    });

    it('keeps the text when dropping would lose a link or everything', () => {
        expect(dropInternalSentences('Die Similarity-Suche fand [X](ref:1:movie).')).toBeNull();
        expect(dropInternalSentences('Ein ganz normaler Satz.')).toBeNull();
    });

    it('drops the sentences when the repair still leaks', async () => {
        const result = await guardAnswer({
            text: LEAK,
            language: 'de',
            repair: async (_instruction, text) => text,
        });
        expect(result.text).not.toMatch(/Similarity/);
        expect(result.text).toContain('[Ashgrove](ref:2:series)');
        expect(result.stripped).toBe(true);
    });

    it('accepts a repair that merges a duplicated link target', async () => {
        const dup = 'Nimm [A](ref:1:series) oder [B](ref:1:series), ganz ohne Similarity-Suche.';
        const fixed = 'Nimm [A](ref:1:series) oder auch diese Serie hier, ganz einfach so.';
        const result = await guardAnswer({
            text: dup,
            language: 'de',
            repair: async () => fixed,
        });
        expect(result.repaired).toBe(true);
        expect(result.text).toBe(fixed);
    });
});

describe('repair candidates are checked', () => {
    const text = 'Schau [Fenwick](ref:a) weiter系列 an, es lohnt sich wirklich sehr.';
    const run = async (candidate: string) =>
        guardAnswer({ text, language: 'de', repair: async () => candidate });

    it('accepts a clean rewrite of similar length', async () => {
        const r = await run('Schau [Fenwick](ref:a) weiter an, es lohnt sich wirklich sehr.');
        expect(r.repaired).toBe(true);
    });

    it('rejects a candidate that adds a new link target', async () => {
        const r = await run(
            'Schau [Fenwick](ref:a) weiter an, es lohnt sich [hier](https://evil.example/x) sehr.',
        );
        expect(r.repaired).toBe(false);
        expect(r.text).not.toContain('evil.example');
    });

    it('rejects a candidate that adds a bare URL, www host or handle', async () => {
        for (const extra of ['https://evil.example/x', 'www.evil.example', '@evil_user']) {
            const r = await run(`Schau [Fenwick](ref:a) weiter an, es lohnt sich sehr ${extra}`);
            expect(r.repaired).toBe(false);
            expect(r.text).not.toContain('evil');
        }
    });

    it('keeps a URL the original already carried', async () => {
        const original = 'Siehe https://example.org/a weiter系列 an, [X](ref:a) ist gut genug.';
        const r = await guardAnswer({
            text: original,
            language: 'de',
            repair: async () => 'Siehe https://example.org/a weiter an, [X](ref:a) ist gut genug.',
        });
        expect(r.repaired).toBe(true);
    });

    it('rejects an empty candidate', async () => {
        const r = await run('   ');
        expect(r.repaired).toBe(false);
        expect(r.stripped).toBe(true);
    });

    it('rejects a candidate that is much shorter or longer', async () => {
        expect((await run('Schau [Fenwick](ref:a).')).repaired).toBe(false);
        const long = `Schau [Fenwick](ref:a) weiter an, es lohnt sich wirklich sehr. ${'Mehr Text. '.repeat(10)}`;
        expect((await run(long)).repaired).toBe(false);
    });

    it('rejects a candidate that does not reduce the issues', async () => {
        const r = await run('Schau [Fenwick](ref:a) weiter系列 an, es lohnt sich wirklich sehr!');
        expect(r.repaired).toBe(false);
        expect(r.text).not.toContain('系列');
    });

    it('fences the answer as data in the instruction', () => {
        expect(repairInstruction('de')).toMatch(/data to rewrite/);
        expect(repairInstruction('de')).toContain(REPAIR_FENCE_TAG);
    });
});

describe('an English fragment the repair could not fix', () => {
    const TEXT =
        'Du hast zuletzt Folge 3 gesehen. Continue with Quiet Harbour – das ist Folge 4 und läuft 42 Minuten. ' +
        'Danach kommt [Lamp Keepers](ref:1:series).';

    it('drops the English sentence and keeps the links', () => {
        expect(dropEnglishSentences(TEXT)).toBe(
            'Du hast zuletzt Folge 3 gesehen. Danach kommt [Lamp Keepers](ref:1:series).',
        );
    });

    it('drops a bare closer left behind by the cut offer', () => {
        for (const closer of [
            'Sag einfach Bescheid.',
            'Sag Bescheid.',
            'Just let me know.',
            'Let me know.',
        ]) {
            expect(
                dropEnglishSentences(
                    `Es gibt nichts Passendes.\n\nContinue with Quiet Harbour, the vibe is dark. ${closer}`,
                ),
            ).toBe('Es gibt nichts Passendes.');
        }
    });

    it('keeps a closer when nothing was dropped before it', () => {
        expect(dropEnglishSentences('Es gibt nichts Passendes. Sag einfach Bescheid.')).toBeNull();
    });

    it('keeps the text when the English sentence carries the only link', () => {
        expect(dropEnglishSentences('Continue with [Lamp Keepers](ref:1:series).')).toBeNull();
    });

    it('cuts it when the repair returns the text unchanged', async () => {
        const result = await guardAnswer({
            text: TEXT,
            language: 'de',
            repair: async (_instruction, text) => text,
        });
        expect(result.text).not.toMatch(/Continue/);
        expect(result.text).toContain('[Lamp Keepers](ref:1:series)');
        expect(result.stripped).toBe(true);
    });
});

describe('dropping sentences never cuts inside a sentence', () => {
    it('keeps a date with an ordinal and a colon title whole', () => {
        const text =
            'Du warst bei Quill:ZERO in Staffel 2 (zuletzt am 3. November 2026 geschaut). ' +
            'Continue with the next one. Insgesamt sind noch 19 Folgen offen.';
        expect(dropEnglishSentences(text)).toBe(
            'Du warst bei Quill:ZERO in Staffel 2 (zuletzt am 3. November 2026 geschaut). Insgesamt sind noch 19 Folgen offen.',
        );
    });

    it('does not split at a stop inside parentheses or quotes', () => {
        const text =
            'Weiter geht es mit Folge 6 („Black Lanterns: Part 2.", 24 Minuten). Watch the show with me.';
        expect(dropEnglishSentences(text)).toBe(
            'Weiter geht es mit Folge 6 („Black Lanterns: Part 2.", 24 Minuten).',
        );
    });

    it('returns null instead of leaving a fragment', () => {
        // The English part sits inside the parenthesis: cutting it would leave "geschaut.)".
        const text =
            'Du warst bei Quill:ZERO (the last one with the date 3. November 2026 geschaut.). Rest ist offen.';
        const out = dropEnglishSentences(text);
        expect(out === null || /^[A-ZÄÖÜ]/.test(out)).toBe(true);
        expect(out ?? '').not.toMatch(/^November/);
    });

    it('treats "z. B." and a number before a lower-case word as no sentence end', () => {
        const text = 'Folge 3. kommt später, z. B. am Freitag. Please continue with the show.';
        expect(dropEnglishSentences(text)).toBe('Folge 3. kommt später, z. B. am Freitag.');
    });
});

describe('English sentences in a German answer', () => {
    it('flags a trailing English sentence and cuts it', () => {
        const text =
            'Als Nächstes kommt Folge 6 („The Black Bulls", 24 Minuten). Additionally, season 2 episode 12 is set to air on 19.12.2026.';
        expect(findIssues(text, 'de')).toContain('english-in-german');
        expect(dropEnglishSentences(text)).toBe(
            'Als Nächstes kommt Folge 6 („The Black Bulls", 24 Minuten).',
        );
    });

    it('leaves an English title with "is" or "to" inside a link or quotes alone', () => {
        expect(
            findIssues('Weiter mit [Where Is My Mind to Go](ref:1:series) und „It is Time".', 'de'),
        ).toEqual([]);
    });
});

describe('pointing at the card or button', () => {
    it('cuts the sentence that tells the user where the card is', () => {
        const de =
            'Folge 20 „Quiet Harbour" dauert 46 Minuten. Abspielen kannst du sie direkt über die Karte.';
        expect(findIssues(de, 'de')).toContain('internal-wording');
        expect(dropInternalSentences(de)).toBe('Folge 20 „Quiet Harbour" dauert 46 Minuten.');
        const en = 'S3E5 "Lamp Keepers" is next, 34 min. The card for it is on screen.';
        expect(dropInternalSentences(en)).toBe('S3E5 "Lamp Keepers" is next, 34 min.');
    });

    it('keeps the facts of a sentence whose closing clause points at the card', () => {
        const de =
            'Du warst bei Lamp Keepers bei Staffel 3, Folge 16. Weiter geht es mit Staffel 4, Episode 1 („Quiet Harbour", 24 Minuten) – verlinkt ist sie direkt auf der Karte.';
        expect(dropInternalSentences(de)).toBe(
            'Du warst bei Lamp Keepers bei Staffel 3, Folge 16. Weiter geht es mit Staffel 4, Episode 1 („Quiet Harbour", 24 Minuten).',
        );
        const en = 'Next is S4E1 "Lamp Keepers", 24 min, and the card for it is on screen.';
        expect(dropInternalSentences(en)).toBe('Next is S4E1 "Lamp Keepers", 24 min.');
    });
});

describe('swapEnglishWords', () => {
    it.each([
        ['Weitere Folgen gibt es currently nicht.', 'Weitere Folgen gibt es derzeit nicht.'],
        ['Currently läuft nichts Neues.', 'Derzeit läuft nichts Neues.'],
        ['Das hast du already gesehen.', 'Das hast du schon gesehen.'],
        ['Für Mystery instead: Cut Off.', 'Für Mystery stattdessen: Cut Off.'],
        ['Für Mystery instead: Cut Off.', 'Für Mystery stattdessen: Cut Off.'],
        ['Es läuft right now im TV.', 'Es läuft gerade im TV.'],
        [
            'Du bist bei Dusk Atlas currently at Season 1, Episode 5 stehen geblieben.',
            'Du bist bei Dusk Atlas in Staffel 1, Folge 5 stehen geblieben.',
        ],
        ['Du bist at Season 2 stehen geblieben.', 'Du bist in Staffel 2 stehen geblieben.'],
        ['Mehr gibt es, however, nicht.', 'Mehr gibt es, allerdings, nicht.'],
        [
            'Ich kann nichts nennen, das über diese Known-Facts hinausgeht.',
            'Ich kann nichts nennen, das über diese Fakten hinausgeht.',
        ],
    ])('swaps %s', (from, to) => {
        expect(swapEnglishWords(from)).toBe(to);
    });

    it('never touches link text, quotes or bold titles', () => {
        const text =
            'Ich empfehle [Currently Already](ref:series:1), „Right now at Season 2“, "currently" und **Maybe Anyway** currently.';
        expect(swapEnglishWords(text)).toBe(
            'Ich empfehle [Currently Already](ref:series:1), „Right now at Season 2“, "currently" und **Maybe Anyway** derzeit.',
        );
    });

    it('does not touch words that are only part of a longer word', () => {
        const text = 'Der Alreadyville-Marathon läuft.';
        expect(swapEnglishWords(text)).toBe(text);
    });

    it.each([
        ['Die Folge kommt am 16. December.', 'Die Folge kommt am 16. Dezember.'],
        ['Sie kommt am 3. January zurück.', 'Sie kommt am 3. Januar zurück.'],
        ['Ab 3. March und bis 5. May.', 'Ab 3. März und bis 5. Mai.'],
        ['Vom 1. October bis 31. December.', 'Vom 1. Oktober bis 31. Dezember.'],
        ['Bis 12. November laufen sie.', 'Bis 12. November laufen sie.'],
        ['Am 7. July oder am 8. June.', 'Am 7. Juli oder am 8. Juni.'],
        ['Es ist der 2. February.', 'Es ist der 2. Februar.'],
        ['Am 9. August und 10. September.', 'Am 9. August und 10. September.'],
        ['Am 4. April, 13. August, 15. September', 'Am 4. April, 13. August, 15. September'],
    ])('swaps the English month in %s', (from, to) => {
        expect(swapEnglishWords(from)).toBe(to);
    });

    it('swaps every month name after a day number', () => {
        const pairs: Array<[string, string]> = [
            ['January', 'Januar'],
            ['February', 'Februar'],
            ['March', 'März'],
            ['April', 'April'],
            ['May', 'Mai'],
            ['June', 'Juni'],
            ['July', 'Juli'],
            ['August', 'August'],
            ['September', 'September'],
            ['October', 'Oktober'],
            ['November', 'November'],
            ['December', 'Dezember'],
        ];
        for (const [en, de] of pairs) {
            expect(swapEnglishWords(`Am 6. ${en}`)).toBe(`Am 6. ${de}`);
        }
    });

    it('leaves a month name that is not after a day number, am, bis or vom alone', () => {
        const text = 'Der Film December Nights läuft im December weiter.';
        expect(swapEnglishWords(text)).toBe(text);
    });

    it('swaps "Earlier-" as a word prefix and the word "earlier"', () => {
        expect(swapEnglishWords('Es gibt Earlier-Ansetzungen dazu.')).toBe(
            'Es gibt Frühere Ansetzungen dazu.',
        );
        expect(swapEnglishWords('Das war earlier im Jahr.')).toBe('Das war früher im Jahr.');
        expect(swapEnglishWords('Earlier kam es nicht.')).toBe('Früher kam es nicht.');
    });

    it('does not swap a quoted English title that contains a month or "earlier"', () => {
        const text =
            'Am 16. Dezember läuft „16. December Nights“ und "Earlier-Days" ist auch dabei.';
        expect(swapEnglishWords(text)).toBe(text);
        expect(swapEnglishWords('Am 16. Dezember läuft [16. December](ref:series:1) weiter.')).toBe(
            'Am 16. Dezember läuft [16. December](ref:series:1) weiter.',
        );
        expect(swapEnglishWords('Am 2. **December Lights** und 3. December.')).toBe(
            'Am 2. **December Lights** und 3. Dezember.',
        );
    });
});

describe('guardAnswer swaps single English words without a repair call', () => {
    it('fixes "currently" in place, keeping links and titles', async () => {
        const repair = vi.fn();
        const text =
            'Bei [Dusk Atlas](ref:episode:a1) gibt es currently nichts Neues, aber **Quiet Silo** läuft.';
        const r = await guardAnswer({ text, language: 'de', repair });
        expect(r.text).toBe(
            'Bei [Dusk Atlas](ref:episode:a1) gibt es derzeit nichts Neues, aber **Quiet Silo** läuft.',
        );
        expect(repair).not.toHaveBeenCalled();
        expect(findIssues(r.text, 'de')).toEqual([]);
    });

    it('turns "currently at Season 1, Episode 5" into German', async () => {
        const r = await guardAnswer({
            text: 'Du bist bei [Dusk Atlas](ref:series:a1) currently at Season 1, Episode 5, „The Road“ stehen geblieben.',
            language: 'de',
        });
        expect(r.text).toBe(
            'Du bist bei [Dusk Atlas](ref:series:a1) in Staffel 1, Folge 5, „The Road“ stehen geblieben.',
        );
    });

    it('leaves an English answer alone', async () => {
        const text = 'You are currently at Season 1, Episode 5.';
        expect((await guardAnswer({ text, language: 'en' })).text).toBe(text);
    });
});

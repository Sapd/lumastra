// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Last check on the assistant's final answer.
 *
 * The model (a mid-size open model) sometimes slips: CJK or Cyrillic
 * fragments in a German sentence, English filler words in German prose, soft
 * hyphens and zero-width characters inside words, and wording about the
 * internals ("similarity search fell back to keyword matching"). The prompt
 * forbids all of it; this is the net under the prompt.
 *
 * Invisible characters are always stripped. For the rest, ONE repair call
 * rewrites the answer, and its result is only used when it keeps every link
 * and is cleaner than the original. Without a repair call (or when it fails)
 * foreign-script fragments are cut out. Link titles and quoted text are
 * exempt: an original title may be in any script.
 *
 * @module server/assistant/assistant-output-guard
 */

import type { AnswerLanguage } from './assistant-language.js';

/** Soft hyphen, zero-width space/joiners, word joiner, BOM, bidi marks. */
const INVISIBLE = /[\u00AD\u200B-\u200F\u2060\uFEFF\u202A-\u202E]/gu;

export function stripInvisible(text: string): string {
    return text.replace(INVISIBLE, '');
}

/** A run of letters from a script that is neither English nor German. */
const FOREIGN_RUN =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Greek}]+/gu;

/** Markdown links `[title](target)` and quoted text: titles keep their own script. */
const EXEMPT = /\[[^\]]*\]\([^)]*\)|"[^"]*"|“[^”]*”|„[^“”]*[“”]|«[^»]*»|»[^«]*«/gu;

/** Scripts a user may legitimately get back when they wrote in it. */
function scriptGroup(ch: string): string {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(ch))
        return 'cjk';
    if (/\p{Script=Cyrillic}/u.test(ch)) return 'cyrillic';
    if (/\p{Script=Arabic}/u.test(ch)) return 'arabic';
    if (/\p{Script=Hebrew}/u.test(ch)) return 'hebrew';
    if (/\p{Script=Thai}/u.test(ch)) return 'thai';
    if (/\p{Script=Devanagari}/u.test(ch)) return 'devanagari';
    return 'greek';
}

function allowedGroups(userMessage: string): Set<string> {
    return new Set((userMessage.match(FOREIGN_RUN) ?? []).map((run) => scriptGroup(run[0])));
}

const maskExempt = (text: string): string => text.replace(EXEMPT, (m) => ' '.repeat(m.length));

/** English words that do not occur in German sentences (lower-case only: titles are capitalised). */
const ENGLISH_IN_GERMAN =
    /(?<![\p{L}-])(?:the|seems|yet|much|however|really|maybe|because|which|would|could|should|your|about|just|very|with|from|have|has|and|though|closest|Closest|matches?|Match(?:es)?|vibes?|Vibes?|anyway|actually|pretty|stuff)(?![\p{L}-])/gu;

/**
 * Words that expose how the answer was found, or that report a failed lookup
 * in German ("konnte ich gerade nicht abrufen", "Die Suche ergab ...").
 * Umlaut words sit outside `\b`, which does not treat "Ä" as a letter.
 */
const INTERNAL_WORDING =
    /\b(?:similarity|keyword[- ]match(?:ing)?|fell back|fall(?:ing)? back to|fallback|tools?|tool pick|via addon|addon|suche ergab|nicht abrufen)\b|Ähnlichkeitssuche|Similarity|Suchlauf|Stichwort-?Abgleich|Stichwortsuche|Fallback/iu;

export type GuardIssue = 'foreign-script' | 'english-in-german' | 'internal-wording';

export function findIssues(
    text: string,
    language: AnswerLanguage | undefined,
    userMessage = '',
): GuardIssue[] {
    const issues: GuardIssue[] = [];
    const visible = maskExempt(text);
    if (language) {
        // A user who writes in Japanese may get Japanese back.
        const allowed = allowedGroups(userMessage);
        const foreign = visible.match(FOREIGN_RUN) ?? [];
        if (foreign.some((run) => !allowed.has(scriptGroup(run[0])))) issues.push('foreign-script');
    }
    if (language === 'de' && new RegExp(ENGLISH_IN_GERMAN).test(visible)) {
        issues.push('english-in-german');
    }
    if (INTERNAL_WORDING.test(visible)) issues.push('internal-wording');
    return issues;
}

/** Cut foreign-script fragments (outside links and quotes) and tidy the gap. */
export function removeForeignScript(text: string, userMessage = ''): string {
    const allowed = allowedGroups(userMessage);
    const masked = maskExempt(text);
    let out = '';
    let last = 0;
    for (const m of masked.matchAll(FOREIGN_RUN)) {
        if (allowed.has(scriptGroup(m[0][0]))) continue;
        out += text.slice(last, m.index);
        last = m.index + m[0].length;
    }
    out += text.slice(last);
    return out.replace(/[ \t]{2,}/g, ' ').replace(/ +([.,;:!?])/g, '$1');
}

/** The distinct link targets, sorted: a repair that merges a duplicated link keeps the same set. */
const linkTargets = (text: string): string[] =>
    [...new Set([...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]))].sort();

/**
 * Last resort for internal wording the repair could not remove: drop the
 * sentences that carry it, as long as the answer keeps at least one sentence
 * and all of its links. Returns null when that is not possible.
 */
export function dropInternalSentences(text: string): string | null {
    const sentences = text.match(/[^.!?\n]+(?:[.!?]+|$)|\n+/g) ?? [text];
    const kept = sentences.filter((part) => !INTERNAL_WORDING.test(maskExempt(part)));
    if (kept.length === sentences.length) return null;
    const out = kept
        .join('')
        .replace(/^\s+/, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (!out || linkTargets(out).join('|') !== linkTargets(text).join('|')) return null;
    return out;
}

export interface GuardResult {
    text: string;
    issues: GuardIssue[];
    /** The repair call produced the text. */
    repaired: boolean;
    /** Foreign fragments were cut instead. */
    stripped: boolean;
}

export type RepairFn = (instruction: string, text: string) => Promise<string>;

const LANGUAGE_NAME: Record<AnswerLanguage, string> = { en: 'English', de: 'German' };

export function repairInstruction(language: AnswerLanguage | undefined): string {
    const name = language ? LANGUAGE_NAME[language] : 'the same language';
    return (
        `Rewrite the answer below in correct, natural ${name}. Use only ${name} words and the Latin alphabet ` +
        'for your own wording; keep movie, series and music titles as they are. Keep every markdown link exactly ' +
        'as it is (same [title](ref:...) text and target). Do not mention searches, tools, similarity, ' +
        'keyword matching, fallbacks or add-ons: just state the answer. Do not add or remove facts. ' +
        'Output only the rewritten answer.'
    );
}

export async function guardAnswer(args: {
    text: string;
    language: AnswerLanguage | undefined;
    userMessage?: string;
    repair?: RepairFn;
}): Promise<GuardResult> {
    const userMessage = args.userMessage ?? '';
    const clean = stripInvisible(args.text);
    const issues = findIssues(clean, args.language, userMessage);
    if (issues.length === 0) return { text: clean, issues, repaired: false, stripped: false };

    if (args.repair) {
        try {
            const candidate = stripInvisible(
                (await args.repair(repairInstruction(args.language), clean)).trim(),
            );
            const sameLinks = linkTargets(candidate).join('|') === linkTargets(clean).join('|');
            if (
                candidate &&
                sameLinks &&
                findIssues(candidate, args.language, userMessage).length < issues.length
            ) {
                return { text: candidate, issues, repaired: true, stripped: false };
            }
        } catch {
            // fall through to the cut below
        }
    }
    let text = clean;
    let stripped = false;
    if (issues.includes('foreign-script')) {
        text = removeForeignScript(text, userMessage);
        stripped = true;
    }
    if (issues.includes('internal-wording')) {
        const dropped = dropInternalSentences(text);
        if (dropped !== null) {
            text = dropped;
            stripped = true;
        }
    }
    return { text, issues, repaired: false, stripped };
}

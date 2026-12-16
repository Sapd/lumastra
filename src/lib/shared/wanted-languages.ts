// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Wanted languages (admin *arr tools): the server-wide audio/subtitle wish and
 * the per-title wish share one code format.
 *
 * Format: lowercase ISO 639-1 codes as produced by `normalizeLanguage`
 * (`de`, `en`, `pt-br`), the same format Lumastra uses for audio and subtitle
 * streams. ISO 639-2 codes and English names are accepted on input and folded
 * to the 2-letter form. Audio lists may also contain the special token
 * `original`, meaning the title's own original language.
 *
 * Pure (no Node imports): used by the client-shared config schema, the server
 * and the request modal.
 */

import { isKnownLanguageCode, isUnknownLanguage, normalizeLanguage } from '$lib/shared/language-codes.js';

/** Audio-only token: the title's original language (from its TMDB metadata). */
export const ORIGINAL_LANGUAGE = 'original';

export const MAX_WANTED_AUDIO = 5;
export const MAX_WANTED_SUBTITLES = 10;

const CODE_PATTERN = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/;

/** One entry to its stored form, or null when it is not a usable language code. */
export function normalizeWantedLanguage(
    raw: string,
    options: { allowOriginal: boolean },
): string | null {
    const lower = raw.trim().toLowerCase();
    if (!lower) return null;
    if (lower === ORIGINAL_LANGUAGE) return options.allowOriginal ? ORIGINAL_LANGUAGE : null;
    const code = normalizeLanguage(lower);
    if (!CODE_PATTERN.test(code) || isUnknownLanguage(code) || !isKnownLanguageCode(code)) {
        return null;
    }
    return code;
}

/** Normalised, deduped, order-kept list. Entries that are not language codes are dropped. */
export function normalizeWantedLanguages(
    raw: readonly string[],
    options: { allowOriginal: boolean; max: number },
): string[] {
    const out: string[] = [];
    for (const entry of raw) {
        const code = normalizeWantedLanguage(String(entry), options);
        if (code && !out.includes(code)) out.push(code);
    }
    return out.slice(0, options.max);
}

/** Entries that are not usable language codes (for save-time validation messages). */
export function invalidWantedLanguages(
    raw: readonly string[],
    options: { allowOriginal: boolean },
): string[] {
    return raw.filter((entry) => normalizeWantedLanguage(String(entry), options) === null);
}

export interface WantedLanguages {
    /** Ordered; may contain {@link ORIGINAL_LANGUAGE}. */
    audio: string[];
    subtitles: string[];
}

/** A stored per-title wish. Empty list on an axis means "use the server default". */
export interface LanguageWishLists {
    audio: string[];
    subtitles: string[];
}

/**
 * The audio languages a title should be judged against: the wish when it names
 * any, else the server default. `original` is resolved to `originalLanguage`
 * (normalised); it is dropped when the title's original language is unknown.
 * Result is normalised, deduped and in preference order.
 */
export function resolveEffectiveAudio(
    wish: Pick<LanguageWishLists, 'audio'> | null | undefined,
    originalLanguage: string | null | undefined,
    serverDefault: readonly string[],
): string[] {
    const source = wish && wish.audio.length > 0 ? wish.audio : serverDefault;
    const original = originalLanguage ? normalizeLanguage(originalLanguage) : '';
    const out: string[] = [];
    for (const entry of source) {
        const code = entry === ORIGINAL_LANGUAGE ? original : normalizeLanguage(entry);
        if (code && !isUnknownLanguage(code) && !out.includes(code)) out.push(code);
    }
    return out;
}

/** The subtitle languages a title should be judged against: the wish, else the server default. */
export function resolveEffectiveSubtitles(
    wish: Pick<LanguageWishLists, 'subtitles'> | null | undefined,
    serverDefault: readonly string[],
): string[] {
    const source = wish && wish.subtitles.length > 0 ? wish.subtitles : serverDefault;
    return normalizeWantedLanguages(source, {
        allowOriginal: false,
        max: MAX_WANTED_SUBTITLES,
    });
}

/**
 * True when the audio list a title is judged against names `original` but the
 * title's original language is unknown, so `resolveEffectiveAudio` drops it. A
 * report shows "original language unknown" instead of reading it as "wants nothing".
 */
export function originalLanguageUnresolved(
    wish: Pick<LanguageWishLists, 'audio'> | null | undefined,
    originalLanguage: string | null | undefined,
    serverDefault: readonly string[],
): boolean {
    const source = wish && wish.audio.length > 0 ? wish.audio : serverDefault;
    if (!source.includes(ORIGINAL_LANGUAGE)) return false;
    const original = originalLanguage ? normalizeLanguage(originalLanguage) : '';
    return !original || isUnknownLanguage(original);
}

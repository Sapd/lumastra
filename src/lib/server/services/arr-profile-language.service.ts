// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Which language each Radarr/Sonarr quality profile targets (admin *arr tools,
 * CAP-13). Read-only: two GETs (`/api/v3/qualityprofile`, `/api/v3/customformat`)
 * through the configured clients, never a write.
 *
 * Rules (checked against the Radarr and Sonarr sources):
 *  - Radarr's QualityProfileResource carries `language: { id, name }` (Radarr v4/v5).
 *    `Original` (id -2) means the title's original language; a language name is
 *    folded to ISO 639-1; `Any` (id -1) or a missing field gives no signal there.
 *  - Sonarr v4's profile has no language. A profile targets language X when a custom
 *    format with a `LanguageSpecification` (fields `value` = language id, `negate`,
 *    `exceptLanguage`) for X is scored positively in the profile's `formatItems`.
 *    Negated or "except" specifications, and negative scores, are not a target.
 *    The same custom-format rule is the fallback for a Radarr profile without a language.
 *  - A profile targets a SET of languages: its own language plus every language of every
 *    positively scored format (a format with several language specs is an OR). The label
 *    is the top-scored one (the profile's own language first); matching uses the whole set.
 *  - A format that also holds a non-language spec, or a `required` flag, still counts its
 *    language: the label is conservative (it names a language the profile can favour).
 *  - No signal: `any`. A language the *arr names that we cannot map: unknown (null),
 *    never `any`.
 *
 * Values: an ISO 639-1 code (`de`, `pt-br`), `original`, `any`, or null (unknown).
 *
 * Dual language ("DL": the release carries its own language plus the original audio) is a
 * flag of its own. A profile is dual-language when its name says so, or when it positively
 * scores a format that does: by name (`German DL`, `Dual Audio`, `MULTi`; never `WEB-DL`), or
 * by two or more distinct language specs that are all required (an AND).
 *
 * Seerr's `/service/{kind}` answers carry no host or port, so the server it offers cannot
 * be matched to Lumastra's client by address: it counts as the same server only when its
 * FULL profile list equals the *arr's (ids and names), and a 4K server is never annotated
 * unless it is the only one of its kind (see the caller).
 */

import { config } from '$lib/server/config.js';
import { radarrClient, sonarrClient } from '$lib/server/sonarr.js';
import { Logger } from '$lib/server/utils/logger.js';
import { isUnknownLanguage, normalizeLanguage } from '$lib/shared/language-codes.js';

const logger = Logger.for('ArrProfileLanguage');

export type ArrKind = 'radarr' | 'sonarr';
export const LANGUAGE_ANY = 'any';
export const LANGUAGE_ORIGINAL = 'original';

/** A good answer is reused this long. */
const CACHE_TTL_MS = 5 * 60_000;
/** A failed (or partial) answer is reused this long, so a down *arr is not hit per panel. */
const NEGATIVE_TTL_MS = 60_000;
/** One deadline for both GETs together. */
const DEADLINE_MS = 3_000;

/** Language ids of Radarr and Sonarr (NzbDrone.Core/Languages/Language.cs, identical in both). */
const LANGUAGE_NAMES: Record<number, string> = {
    1: 'English',
    2: 'French',
    3: 'Spanish',
    4: 'German',
    5: 'Italian',
    6: 'Danish',
    7: 'Dutch',
    8: 'Japanese',
    9: 'Icelandic',
    10: 'Chinese',
    11: 'Russian',
    12: 'Polish',
    13: 'Vietnamese',
    14: 'Swedish',
    15: 'Norwegian',
    16: 'Finnish',
    17: 'Turkish',
    18: 'Portuguese',
    19: 'Flemish',
    20: 'Greek',
    21: 'Korean',
    22: 'Hungarian',
    23: 'Hebrew',
    24: 'Lithuanian',
    25: 'Czech',
    26: 'Arabic',
    27: 'Hindi',
    28: 'Bulgarian',
    29: 'Malayalam',
    30: 'Ukrainian',
    31: 'Slovak',
    32: 'Thai',
    33: 'Portuguese (Brazil)',
    34: 'Spanish (Latino)',
    35: 'Romanian',
    36: 'Latvian',
    37: 'Persian',
    38: 'Catalan',
    39: 'Croatian',
    40: 'Serbian',
    41: 'Bosnian',
    42: 'Estonian',
    43: 'Tamil',
    44: 'Indonesian',
    45: 'Macedonian',
    46: 'Slovenian',
    47: 'Azerbaijani',
    48: 'Uzbek',
    49: 'Malay',
    50: 'Urdu',
    51: 'Romansh',
    52: 'Georgian',
    53: 'Irish',
};
const NAME_OVERRIDES: Record<string, string> = {
    flemish: 'nl',
    'portuguese (brazil)': 'pt-br',
    'spanish (latino)': 'es',
};

/** An *arr language name to `any` / `original` / an ISO code; null when it names no language. */
export function languageFromName(name: unknown): string | null {
    if (typeof name !== 'string') return null;
    const lower = name.trim().toLowerCase();
    if (lower === '') return null;
    if (lower === 'any') return LANGUAGE_ANY;
    if (lower === 'original') return LANGUAGE_ORIGINAL;
    const code = NAME_OVERRIDES[lower] ?? normalizeLanguage(lower);
    return /^[a-z]{2}(-[a-z]{2})?$/.test(code) && !isUnknownLanguage(code) ? code : null;
}

function languageFromId(id: unknown): string | null {
    if (id === -2) return LANGUAGE_ORIGINAL;
    if (typeof id !== 'number') return null;
    const name = LANGUAGE_NAMES[id];
    return name ? languageFromName(name) : null;
}

/**
 * `DL`, `Dual …`, `Multi…` as a word of its own. `WEB-DL`/`WEBDL` are a source, and
 * `Multi-Episode`, `Multi Season Pack`, `Multi-Subs`, `Multi Disc` are not about audio.
 */
const DUAL_NAME = new RegExp(
    [
        // Not a word part, not after WEB (a source) and not after a negation ("No DL", "Not Dual").
        '(?<![a-z0-9])(?<!web[\\s._-])(?<!\\b(?:no|not|non|without)[\\s._-]+)',
        '(?:',
        // DL, but not DLRip (a source).
        'dl(?![\\s._-]*rip)',
        // Dual, but not Dual Subs / Dual Layer.
        '|dual(?![\\s._-]*(?:sub|subs|layer))',
        // Multi, but not Multi-Episode / Season / Subs / Disc / Part / Pack / Track.
        '|multi(?![\\s._-]*(?:ep|episode|season|sub|subs|disc|disk|part|cd|pack|track))',
        ')(?![a-z0-9])',
    ].join(''),
    'i',
);

/** True when a profile or custom format name says dual language. */
export function namesDualLanguage(name: unknown): boolean {
    return typeof name === 'string' && DUAL_NAME.test(name);
}

interface RawField {
    name?: unknown;
    value?: unknown;
}

/** custom format id -> the languages its non-negated, non-"except" language specs name (OR). */
function languageFormats(formats: unknown[]): Map<number, string[]> {
    return scanFormats(formats).languages;
}

/** Ids of the custom formats that mean dual language (see the header). */
function dualFormats(formats: unknown[]): Set<number> {
    return scanFormats(formats).dual;
}

function scanFormats(formats: unknown[]): { languages: Map<number, string[]>; dual: Set<number> } {
    const out = new Map<number, string[]>();
    const dual = new Set<number>();
    for (const format of formats) {
        const f = format as { id?: unknown; name?: unknown; specifications?: unknown };
        if (typeof f?.id !== 'number') continue;
        if (namesDualLanguage(f.name)) dual.add(f.id);
        if (!Array.isArray(f.specifications)) continue;
        const languages: string[] = [];
        const required = new Set<string>();
        for (const spec of f.specifications as Array<Record<string, unknown>>) {
            if (spec?.implementation !== 'LanguageSpecification' || spec.negate === true) continue;
            const fields = Array.isArray(spec.fields) ? (spec.fields as RawField[]) : [];
            const field = (name: string) =>
                fields.find((x) => typeof x?.name === 'string' && x.name.toLowerCase() === name)
                    ?.value;
            if (field('exceptlanguage') === true) continue;
            const language = languageFromId(field('value'));
            if (language && language !== LANGUAGE_ANY && !languages.includes(language)) {
                languages.push(language);
            }
            if (language && language !== LANGUAGE_ANY && spec.required === true)
                required.add(language);
        }
        if (languages.length > 0) out.set(f.id, languages);
        if (required.size >= 2) dual.add(f.id);
    }
    return { languages: out, dual };
}

export interface ArrProfileLanguage {
    id: number;
    name: string;
    /** `any`, `original`, an ISO code, or null (the *arr names a language we cannot map). */
    language: string | null;
    /** Every language the profile targets (empty for `any` and unknown). */
    languages: string[];
    /** The profile favours dual-language releases (its language plus the original audio). */
    dualLanguage: boolean;
}

/** Pure: the language of every profile from the two raw *arr answers. */
export function deriveProfileLanguages(
    profiles: unknown[],
    formats: unknown[],
): ArrProfileLanguage[] {
    const byFormat = languageFormats(formats);
    const dualIds = dualFormats(formats);
    const out: ArrProfileLanguage[] = [];
    for (const raw of profiles) {
        const p = raw as {
            id?: unknown;
            name?: unknown;
            language?: { name?: unknown } | null;
            formatItems?: unknown;
        };
        if (typeof p?.id !== 'number' || typeof p.name !== 'string') continue;

        const ranked: Array<{ code: string; score: number }> = [];
        let dualLanguage = namesDualLanguage(p.name);
        const own = languageFromName(p.language?.name);
        if (own && own !== LANGUAGE_ANY)
            ranked.push({ code: own, score: Number.POSITIVE_INFINITY });
        const ownUnknown = typeof p.language?.name === 'string' && own === null;

        if (Array.isArray(p.formatItems)) {
            for (const item of p.formatItems as Array<{ format?: unknown; score?: unknown }>) {
                const score = typeof item?.score === 'number' ? item.score : 0;
                if (score <= 0 || typeof item?.format !== 'number') continue;
                if (dualIds.has(item.format)) dualLanguage = true;
                for (const code of byFormat.get(item.format) ?? []) ranked.push({ code, score });
            }
        }
        ranked.sort((a, b) => b.score - a.score);
        const languages = [...new Set(ranked.map((r) => r.code))];
        out.push({
            id: p.id,
            name: p.name,
            language: languages[0] ?? (ownUnknown ? null : LANGUAGE_ANY),
            languages,
            dualLanguage,
        });
    }
    return out;
}

interface CacheEntry {
    at: number;
    ttl: number;
    value: ArrProfileLanguage[] | null;
}
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<ArrProfileLanguage[] | null>>();

/** Test hook. */
export function resetArrProfileLanguageCache(): void {
    cache.clear();
    inflight.clear();
}

const FAILED = Symbol('failed');

async function fetchProfiles(
    kind: ArrKind,
): Promise<{ value: ArrProfileLanguage[] | null; ttl: number }> {
    const client = kind === 'radarr' ? radarrClient : sonarrClient;
    const failure = { value: null, ttl: NEGATIVE_TTL_MS };
    if (!client.isConfigured()) return failure;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('deadline')), DEADLINE_MS);
    });
    try {
        const [profiles, formats] = await Promise.race([
            Promise.all([
                client.getOrThrow<unknown>('/api/v3/qualityprofile'),
                client.getOrThrow<unknown>('/api/v3/customformat').catch(() => FAILED),
            ]),
            deadline,
        ]);
        if (!Array.isArray(profiles)) return failure;
        const formatsOk = Array.isArray(formats);
        // Sonarr has no other language signal: without the formats every profile would read "any".
        if (!formatsOk && kind === 'sonarr') return failure;
        return {
            value: deriveProfileLanguages(profiles, formatsOk ? formats : []),
            // Radarr's own language field still answers; remember the partial answer only briefly.
            ttl: formatsOk ? CACHE_TTL_MS : NEGATIVE_TTL_MS,
        };
    } catch (error) {
        logger.warn('profile languages unavailable', {
            kind,
            error: error instanceof Error ? error.message : 'unknown',
        });
        return failure;
    } finally {
        clearTimeout(timer);
    }
}

function loadArrProfiles(kind: ArrKind): Promise<ArrProfileLanguage[] | null> {
    // One entry per configured address, so a changed URL never serves another server's answer.
    const key = `${kind}:${kind === 'radarr' ? config.RADARRURL : config.SONARRURL}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return Promise.resolve(hit.value);
    const running = inflight.get(key);
    if (running) return running;
    const promise = fetchProfiles(kind)
        .then(({ value, ttl }) => {
            cache.set(key, { at: Date.now(), ttl, value });
            return value;
        })
        .finally(() => inflight.delete(key));
    inflight.set(key, promise);
    return promise;
}

export interface OfferedProfileLanguage {
    language: string | null;
    languages: string[];
    dualLanguage: boolean;
}

/**
 * The language of each profile Seerr offers for one server, keyed by profile id, or null
 * when nothing may be said: the *arr is not configured or unreachable, or it is not the
 * server Seerr offers. The server counts as the same one only when the offered profiles
 * and the *arr's profiles are the identical set (ids and names).
 */
export async function getOfferedProfileLanguages(
    kind: ArrKind,
    offered: ReadonlyArray<{ id: number; name: string }>,
): Promise<Map<number, OfferedProfileLanguage> | null> {
    if (offered.length === 0) return null;
    const known = await loadArrProfiles(kind);
    if (!known || known.length !== offered.length) return null;
    const norm = (s: string) => s.trim().toLowerCase();
    const out = new Map<number, OfferedProfileLanguage>();
    for (const profile of offered) {
        const own = known.find((k) => k.id === profile.id && norm(k.name) === norm(profile.name));
        if (!own) return null;
        out.set(profile.id, {
            language: own.language,
            languages: own.languages,
            dualLanguage: own.dualLanguage,
        });
    }
    return out.size === known.length ? out : null;
}

const baseOf = (code: string): string => code.split('-')[0];

function targets(languages: readonly string[], wish: string, mode: 'exact' | 'base'): boolean {
    return mode === 'exact'
        ? languages.includes(wish)
        : languages.some((l) => baseOf(l) === baseOf(wish) && l !== 'original');
}

type SuggestInput = {
    id: number;
    language: string | null;
    languages?: string[];
    dualLanguage?: boolean;
};

/**
 * The profile to preselect, or null. Dual language wins: a DL release carries both
 * languages, so the wish only decides between single-language profiles.
 *  - Nothing when no profile has a language or is DL. Without a DL profile, nothing either
 *    when the profile in place is not found.
 *  - Some profile is DL: preselect a DL profile, whatever the wish and whatever the profile
 *    in place (an `any` default too). Among several, the one
 *    covering the wish best (exact, base language, then via `original` or the title's
 *    original language: a German DL release of an English film has the English audio
 *    too), then the server default, then the first listed. A DL profile in place stays
 *    unless it misses the wish and another DL profile covers it.
 *  - No DL profile: the wish decides as before: exact, then base language (pt matches
 *    pt-br); the profile in place stays when it covers the wish; no wish, no change; never
 *    away from a profile in place without a real language (`any`, unknown).
 *  - `noMatch`: a wish, no DL profile, and no profile with a real language covers it.
 */
export function suggestProfile(
    profiles: ReadonlyArray<SuggestInput>,
    wishLanguage: string | null,
    currentProfileId: number | null,
    defaultProfileId: number | null,
    originalLanguage: string | null = null,
): { suggestedProfileId: number | null; noMatch: boolean } {
    const none = { suggestedProfileId: null, noMatch: false };
    const setOf = (p: SuggestInput) =>
        p.languages ?? (p.language && p.language !== LANGUAGE_ANY ? [p.language] : []);
    const known = (p: SuggestInput) => setOf(p).length > 0 || p.dualLanguage === true;
    if (!profiles.some(known)) return none;
    const current = profiles.find((p) => p.id === currentProfileId) ?? null;

    /** 3 exact, 2 base, 1 via the original language (DL only), 0 not covered. */
    const cover = (p: SuggestInput): number => {
        if (wishLanguage === null) return 0;
        const set = setOf(p);
        if (targets(set, wishLanguage, 'exact')) return 3;
        if (targets(set, wishLanguage, 'base')) return 2;
        if (!p.dualLanguage) return 0;
        if (wishLanguage === LANGUAGE_ORIGINAL) return 1;
        return originalLanguage && baseOf(originalLanguage) === baseOf(wishLanguage) ? 1 : 0;
    };
    const bestOf = (pool: SuggestInput[]): number => {
        const top = Math.max(...pool.map(cover));
        const best = pool.filter((p) => cover(p) === top);
        return (best.find((p) => p.id === defaultProfileId) ?? best[0]).id;
    };
    const suggest = (id: number) =>
        id === current?.id ? none : { suggestedProfileId: id, noMatch: false };

    const dual = profiles.filter((p) => p.dualLanguage === true);
    if (dual.length > 0) {
        if (current?.dualLanguage && (cover(current) > 0 || !dual.some((p) => cover(p) > 0))) {
            return none;
        }
        return suggest(bestOf(dual));
    }

    if (!current || !known(current) || wishLanguage === null || cover(current) > 0) return none;
    const covering = profiles.filter((p) => cover(p) > 0);
    if (covering.length === 0) return { suggestedProfileId: null, noMatch: true };
    return suggest(bestOf(covering));
}

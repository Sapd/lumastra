// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Wanted languages and per-title language wishes (admin *arr tools).
 *
 * Seerr has no field for the language a request wants, so Lumastra stores it
 * (table arr_language_wishes). Nothing here writes to Sonarr, Radarr or Seerr.
 *
 * Language codes are lowercase ISO 639-1 (`de`, `en`, `pt-br`), the format of
 * Lumastra's own stream languages; audio lists may hold the token `original`
 * (the title's original language). An empty list on a wish axis means "use the
 * server default" (the CAP-10 settings).
 *
 * Exposed to the language report and the approve options:
 *   getWantedLanguages()                      server default
 *   getLanguageWishes(sql, keys)              batched, one query
 *   resolveEffectiveAudio(wish, original)     list to judge a title against
 *   resolveEffectiveSubtitles(wish)           same, subtitles
 */

import type postgres from 'postgres';
import { config } from '$lib/server/config.js';
import { jellyseerrClient, RequestStatus } from '$lib/server/jellyseerr.js';
import { checkRateLimit } from '$lib/server/middleware/valkey-rate-limit.js';
import {
    deleteOwnLanguageWish,
    getLanguageWish,
    removeLanguageWish,
    updateRequesterLanguageWish,
    upsertAdminLanguageWish,
    upsertRequesterLanguageWish,
    type LanguageWish,
    type LanguageWishKey,
} from '$lib/server/database/queries/arr-language-wishes.queries.js';
import {
        invalidWantedLanguages,
    MAX_WANTED_SUBTITLES,
    normalizeWantedLanguages,
    originalLanguageUnresolved as originalUnresolved,
    ORIGINAL_LANGUAGE,
    resolveEffectiveAudio as resolveAudio,
    resolveEffectiveSubtitles as resolveSubtitles,
    type LanguageWishLists,
    type WantedLanguages,
} from '$lib/shared/wanted-languages.js';

export { getLanguageWishes, wishMapKey } from '$lib/server/database/queries/arr-language-wishes.queries.js';
export type {
    LanguageWish,
    LanguageWishKey,
    WishMediaType,
} from '$lib/server/database/queries/arr-language-wishes.queries.js';
export { ORIGINAL_LANGUAGE } from '$lib/shared/wanted-languages.js';

/** The server-wide wanted languages (CAP-10): audio in preference order, subtitles. */
export function getWantedLanguages(): WantedLanguages {
    return {
        audio: config.WANTED_AUDIO_LANGUAGES,
        subtitles: config.WANTED_SUBTITLE_LANGUAGES,
    };
}

/**
 * The audio languages a title is judged against: its wish when that names any,
 * else the server default. `original` becomes `originalLanguage` (dropped when
 * unknown). Normalised, deduped, in preference order.
 */
export function resolveEffectiveAudio(
    wish: Pick<LanguageWishLists, 'audio'> | null | undefined,
    originalLanguage: string | null | undefined,
): string[] {
    return resolveAudio(wish, originalLanguage, config.WANTED_AUDIO_LANGUAGES);
}

/** The subtitle languages a title is judged against: its wish when set, else the server default. */
export function resolveEffectiveSubtitles(
    wish: Pick<LanguageWishLists, 'subtitles'> | null | undefined,
): string[] {
    return resolveSubtitles(wish, config.WANTED_SUBTITLE_LANGUAGES);
}

/**
 * True when the title is judged against `original` but its original language is
 * unknown, so {@link resolveEffectiveAudio} drops it: a report shows "original
 * language unknown" instead of reading it as "wants nothing".
 */
export function originalLanguageUnresolved(
    wish: Pick<LanguageWishLists, 'audio'> | null | undefined,
    originalLanguage: string | null | undefined,
): boolean {
    return originalUnresolved(wish, originalLanguage, config.WANTED_AUDIO_LANGUAGES);
}

/**
 * Choices offered to a requester. Audio: the server's wanted audio languages in
 * their order, plus `original` when the admin left it out; the first entry is the
 * default. Subtitles: the server's wanted subtitle languages.
 */
export function getWishOptions(): WantedLanguages {
    const audio = [...config.WANTED_AUDIO_LANGUAGES];
    if (!audio.includes(ORIGINAL_LANGUAGE)) audio.push(ORIGINAL_LANGUAGE);
    return { audio, subtitles: [...config.WANTED_SUBTITLE_LANGUAGES] };
}

export interface WishActor {
    userId: string;
    /** Name Seerr knows the user by (dev-user override applied). */
    username: string;
    isAdmin: boolean;
    hasRequestPermission: boolean;
}

export interface SaveWishInput extends LanguageWishKey {
    audio: string[];
    subtitles: string[];
    requestId?: number;
}

export type SaveWishResult =
    /** `wish` is null when nothing was left to keep (both lists empty: the row is removed). */
    | { kind: 'saved'; wish: LanguageWish | null; before: LanguageWish | null }
    /** `unknown`: not a known language code; `not_offered`: a code this server does not offer; `too_many`: more than one audio language (after dedupe) or too many subtitles. */
    | {
          kind: 'invalid';
          field: 'audio' | 'subtitles';
          reason: 'unknown' | 'not_offered' | 'too_many';
      }
    /** No request permission, or the request id is not the caller's open request for this title. */
    | { kind: 'forbidden' }
    /**
     * The caller may not write this title's wish: it is set by an admin or owned by
     * someone else, or there is none and no request id proves a request. One answer
     * for all of them, so it says nothing about whether a wish exists.
     */
    | { kind: 'conflict' }
    | { kind: 'rate_limited'; retryAfter: number }
    /** Seerr could not confirm the request. */
    | { kind: 'unavailable' };

/** What a viewer gets to know about a title's wish. */
export interface WishState {
    wish: LanguageWish | null;
    /** A wish exists that this viewer may not change (set by an admin, or owned by someone else). */
    locked: boolean;
    options: WantedLanguages;
}

const PUT_RATE_LIMIT = 20;
const PUT_RATE_WINDOW = 60;

/**
 * The wish and choices the viewer may see. An admin sees any title's wish. A user
 * sees only their own, plus whether a wish they cannot change exists. Choices go
 * only to people who may request (or administer).
 */
export async function getWishState(
    sql: postgres.Sql,
    actor: WishActor,
    key: LanguageWishKey,
): Promise<WishState> {
    const row = await getLanguageWish(sql, key);
    const options =
        actor.isAdmin || actor.hasRequestPermission ? getWishOptions() : { audio: [], subtitles: [] };
    if (actor.isAdmin) return { wish: row, locked: false, options };
    const own = row !== null && row.requesterUserId === actor.userId;
    return {
        wish: own ? row : null,
        locked: row !== null && !(own && !row.adminSet),
        options,
    };
}

/** Does Seerr say this is the caller's own open (pending or approved) request for this title? */
async function ownsOpenRequest(
    actor: WishActor,
    key: LanguageWishKey,
    requestId: number,
): Promise<'yes' | 'no' | 'unavailable'> {
    const link = await jellyseerrClient.resolveUserLink(actor.username);
    if (link.state === 'unavailable') return 'unavailable';
    if (link.state !== 'linked') return 'no';
    const request = await jellyseerrClient.getRequestById(requestId);
    if (!request) return 'no';
    const open =
        request.status === RequestStatus.PENDING_APPROVAL ||
        request.status === RequestStatus.APPROVED;
    return open &&
        request.requestedBy?.id === link.user.id &&
        request.media?.tmdbId === key.tmdbId &&
        request.type === key.mediaType
        ? 'yes'
        : 'no';
}

/**
 * Store a wish; one wish per title.
 *
 * Admin: writes any title's wish and marks it admin-set; both lists empty removes it. Admin rows are unowned unless the admin names their own open request.
 * User: only for a title they have just requested (the Seerr request id is checked:
 * theirs, this title, still open) or to change a wish they own that no admin has
 * set. The check and the write are one SQL statement, so ownership never moves and
 * there is no gap to race through. A language already in the stored wish stays valid
 * on re-save even if the server no longer offers it.
 */
export async function saveLanguageWish(
    sql: postgres.Sql,
    actor: WishActor,
    input: SaveWishInput,
): Promise<SaveWishResult> {
    // Cheap local checks first.
    if (invalidWantedLanguages(input.audio, { allowOriginal: true }).length > 0) {
        return { kind: 'invalid', field: 'audio', reason: 'unknown' };
    }
    if (invalidWantedLanguages(input.subtitles, { allowOriginal: false }).length > 0) {
        return { kind: 'invalid', field: 'subtitles', reason: 'unknown' };
    }
    // Normalise and dedupe first, then bound: three spellings of one language are one language.
    const audio = normalizeWantedLanguages(input.audio, {
        allowOriginal: true,
        max: Number.MAX_SAFE_INTEGER,
    });
    const subtitles = normalizeWantedLanguages(input.subtitles, {
        allowOriginal: false,
        max: Number.MAX_SAFE_INTEGER,
    });
    if (audio.length > 1) return { kind: 'invalid', field: 'audio', reason: 'too_many' };
    if (subtitles.length > MAX_WANTED_SUBTITLES) {
        return { kind: 'invalid', field: 'subtitles', reason: 'too_many' };
    }
    const key: LanguageWishKey = { mediaType: input.mediaType, tmdbId: input.tmdbId };
    const empty = audio.length === 0 && subtitles.length === 0;

    if (actor.isAdmin) {
        if (empty) {
            const before = await removeLanguageWish(sql, key);
            return { kind: 'saved', wish: null, before };
        }
        // Rows an admin writes have no owner, unless the admin names their own open
        // Seerr request for this title (checked like a user's): then the admin owns a NEW
        // row. An existing row keeps its owner, and the row is admin-set either way.
        let ownerUserId: string | null = null;
        if (input.requestId !== undefined) {
            const refused = await confirmOwnRequest(actor, key, input.requestId);
            if (refused) return refused;
            ownerUserId = actor.userId;
        }
        const { wish, before } = await upsertAdminLanguageWish(sql, {
            ...key,
            audio,
            subtitles,
            requestId: input.requestId ?? null,
            ownerUserId,
            updatedBy: actor.userId,
        });
        return { kind: 'saved', wish, before };
    }

    if (!actor.hasRequestPermission) return { kind: 'forbidden' };
    const before = await getLanguageWish(sql, key);
    // A user picks from what the server offers, or keeps what their own wish already holds.
    const options = getWishOptions();
    const kept = before !== null && before.requesterUserId === actor.userId ? before : null;
    if (audio.some((a) => !options.audio.includes(a) && !kept?.audio.includes(a))) {
        return { kind: 'invalid', field: 'audio', reason: 'not_offered' };
    }
    if (subtitles.some((s) => !options.subtitles.includes(s) && !kept?.subtitles.includes(s))) {
        return { kind: 'invalid', field: 'subtitles', reason: 'not_offered' };
    }
    // Someone else's wish, or one an admin set: nothing to do, before any limiter or Seerr call.
    // The SQL below stays the authority; this only saves the round trips.
    if (before !== null && (before.requesterUserId !== actor.userId || before.adminSet)) {
        return { kind: 'conflict' };
    }

    if (empty) {
        // Nothing to keep: the user's own, admin-unset wish goes. Nothing removed is a refusal.
        const removed = await deleteOwnLanguageWish(sql, key, actor.userId);
        return removed ? { kind: 'saved', wish: null, before } : { kind: 'conflict' };
    }

    const write = { ...key, audio, subtitles, userId: actor.userId, requestId: input.requestId };
    let wish: LanguageWish | null;
    if (input.requestId === undefined) {
        wish = await updateRequesterLanguageWish(sql, write);
    } else {
        const refused = await confirmOwnRequest(actor, key, input.requestId);
        if (refused) return refused;
        wish = await upsertRequesterLanguageWish(sql, write);
    }
    return wish ? { kind: 'saved', wish, before } : { kind: 'conflict' };
}

/** Rate limit, then ask Seerr whether this is the caller's open request for the title. Null when it is. */
async function confirmOwnRequest(
    actor: WishActor,
    key: LanguageWishKey,
    requestId: number,
): Promise<SaveWishResult | null> {
    const limit = await checkRateLimit(
        `language-wish:${actor.userId}`,
        PUT_RATE_LIMIT,
        PUT_RATE_WINDOW,
    );
    if (!limit.allowed) {
        return {
            kind: 'rate_limited',
            retryAfter: Math.max(1, limit.resetAt - Math.floor(Date.now() / 1000)),
        };
    }
    const verdict = await ownsOpenRequest(actor, key, requestId);
    if (verdict === 'unavailable') return { kind: 'unavailable' };
    return verdict === 'no' ? { kind: 'forbidden' } : null;
}

/**
 * Remove a wish: an admin any, a user only their own that no admin has set. Always
 * the same quiet answer to the caller, whether or not a row existed or was removed.
 * Returns the wish that was there before, for the audit trail (admin only).
 */
export async function clearLanguageWish(
    sql: postgres.Sql,
    actor: WishActor,
    key: LanguageWishKey,
): Promise<{ removed: boolean; before: LanguageWish | null }> {
    if (actor.isAdmin) {
        const before = await removeLanguageWish(sql, key);
        return { removed: before !== null, before };
    }
    return { removed: await deleteOwnLanguageWish(sql, key, actor.userId), before: null };
}

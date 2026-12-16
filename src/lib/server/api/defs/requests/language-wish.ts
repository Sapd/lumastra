// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/requests/language-wish.ts
 *
 * GET    /api/requests/language-wish?mediaType=movie|tv&tmdb=<id>
 * PUT    /api/requests/language-wish   { mediaType, tmdbId, audio, subtitles, requestId? }
 * DELETE /api/requests/language-wish?mediaType=movie|tv&tmdb=<id>
 *
 * The audio and subtitle language wish of one requested title. Seerr has no
 * such field, so Lumastra stores it. GET also returns the choices (the server's
 * wanted languages) for the request picker.
 *
 * Auth: any signed-in user. A user sees and changes only their own wish; a full
 * admin (the principal's verdict, not a moderator) any title's. A user sets a
 * wish for a title they have just requested by passing that Seerr request id
 * (checked against Seerr: theirs, this title, pending or approved). Once an admin
 * has set a wish, only an admin changes it.
 *
 * Answers that do not reveal whether someone else's wish exists:
 *   PUT    refused write (locked, someone else's, or no wish and no request id) -> 409
 *   DELETE always 204 (a no-op unless it is the caller's own, admin-unset wish)
 *   GET    {wish: own|null, locked, options}; options only for people who may request
 * Gate: FEATURE_ARR_ADMIN_TOOLS; 404 when it is off.
 * Surface: internal-only (not part of /api/v1).
 */

import { json, type RequestEvent } from '@sveltejs/kit';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { config } from '$lib/server/config.js';
import { getDb } from '$lib/server/database/connection.js';
import { localsIsAdmin } from '$lib/server/auth/locals-admin.js';
import { getEffectiveUser } from '$lib/server/dev-user.js';
import { readBoundedJson } from '$lib/server/utils/bounded-body-reader.js';
import { auditActor, auditLog } from '$lib/server/utils/audit-log.js';
import {
    clearLanguageWish,
    getWishState,
    saveLanguageWish,
    type LanguageWish,
    type WishActor,
} from '$lib/server/services/arr-language-wish.service.js';
import {
    LanguageWishBodySchema,
    LanguageWishKeyQuerySchema,
    LanguageWishResponseSchema,
    type LanguageWishResponse,
} from '$lib/schemas/arr-language-wish.js';

const NO_STORE = { headers: { 'Cache-Control': 'private, no-store' } };

function viewOf(wish: LanguageWish | null, actor: WishActor): LanguageWishResponse['wish'] {
    if (!wish) return null;
    return {
        audio: wish.audio,
        subtitles: wish.subtitles,
        requestId: wish.requestId,
        updatedAt: wish.updatedAt,
        own: wish.requesterUserId === actor.userId,
        adminSet: wish.adminSet,
    };
}

const auditShape = (w: LanguageWish | null) =>
    w ? { audio: w.audio, subtitles: w.subtitles, adminSet: w.adminSet } : null;

export const def = defineEndpoint({
    auth: { kind: 'user' },
    visibility: 'internal',
    handlers: {
        GET: async (event) => {
            const actor = actorOf(event);
            if (!actor) return ApiProblem.unauthorized();
            if (!config.FEATURE_ARR_ADMIN_TOOLS) return ApiProblem.notFound();
            const query = LanguageWishKeyQuerySchema.safeParse(
                Object.fromEntries(event.url.searchParams),
            );
            if (!query.success) return ApiProblem.validationFailed('Invalid title');
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database not available');

            const state = await getWishState(sql, actor, {
                mediaType: query.data.mediaType,
                tmdbId: query.data.tmdb,
            });
            return json(
                LanguageWishResponseSchema.parse({
                    options: state.options,
                    wish: viewOf(state.wish, actor),
                    locked: state.locked,
                }),
                NO_STORE,
            );
        },

        PUT: async (event) => {
            const actor = actorOf(event);
            if (!actor) return ApiProblem.unauthorized();
            if (!config.FEATURE_ARR_ADMIN_TOOLS) return ApiProblem.notFound();
            let raw: unknown;
            try {
                raw = await readBoundedJson(event.request);
            } catch {
                return ApiProblem.validationFailed('Invalid JSON body');
            }
            const parsed = LanguageWishBodySchema.safeParse(raw);
            if (!parsed.success) {
                return ApiProblem.validationFailed(
                    parsed.error.issues.map((i) => ({
                        field: i.path.join('.'),
                        message: i.message,
                    })),
                );
            }
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database not available');

            const body = parsed.data;
            const result = await saveLanguageWish(sql, actor, {
                mediaType: body.mediaType,
                tmdbId: body.tmdbId,
                audio: body.audio,
                subtitles: body.subtitles,
                requestId: body.requestId,
            });
            if (result.kind === 'forbidden') return ApiProblem.forbidden();
            if (result.kind === 'conflict') {
                return ApiProblem.conflict('Languages for this title are already set');
            }
            if (result.kind === 'rate_limited') {
                return ApiProblem.rateLimited(result.retryAfter);
            }
            if (result.kind === 'unavailable') {
                return ApiProblem.dependencyUnavailable('Seerr is not reachable');
            }
            if (result.kind === 'invalid') {
                return ApiProblem.validationFailed([
                    {
                        field: result.field,
                        message:
                            result.reason === 'unknown'
                                ? 'Not a known language code'
                                : result.reason === 'too_many'
                                  ? 'Too many languages'
                                  : 'Not a language this server offers',
                    },
                ]);
            }
            // A clear is logged only when a row was actually removed.
            if (actor.isAdmin && (result.wish || result.before)) {
                auditLog(
                    result.wish ? 'arr.language_wish.set' : 'arr.language_wish.clear',
                    `${body.mediaType}:${body.tmdbId}`,
                    auditActor(event),
                    {
                        mediaType: body.mediaType,
                        tmdbId: body.tmdbId,
                        ownerUserId: (result.wish ?? result.before)?.requesterUserId ?? null,
                        before: auditShape(result.before),
                        after: auditShape(result.wish),
                        userId: actor.userId,
                    },
                );
            }
            const state = await getWishState(sql, actor, {
                mediaType: body.mediaType,
                tmdbId: body.tmdbId,
            });
            return json(
                LanguageWishResponseSchema.parse({
                    options: state.options,
                    wish: viewOf(state.wish, actor),
                    locked: state.locked,
                }),
                NO_STORE,
            );
        },

        DELETE: async (event) => {
            const actor = actorOf(event);
            if (!actor) return ApiProblem.unauthorized();
            if (!config.FEATURE_ARR_ADMIN_TOOLS) return ApiProblem.notFound();
            const query = LanguageWishKeyQuerySchema.safeParse(
                Object.fromEntries(event.url.searchParams),
            );
            if (!query.success) return ApiProblem.validationFailed('Invalid title');
            const sql = getDb();
            if (!sql) return ApiProblem.dependencyUnavailable('Database not available');

            const key = { mediaType: query.data.mediaType, tmdbId: query.data.tmdb };
            const { removed, before } = await clearLanguageWish(sql, actor, key);
            if (removed && actor.isAdmin) {
                auditLog(
                    'arr.language_wish.clear',
                    `${key.mediaType}:${key.tmdbId}`,
                    auditActor(event),
                    {
                        mediaType: key.mediaType,
                        tmdbId: key.tmdbId,
                        ownerUserId: before?.requesterUserId ?? null,
                        before: auditShape(before),
                        after: null,
                        userId: actor.userId,
                    },
                );
            }
            return new Response(null, { status: 204 });
        },
    },
});

function actorOf(event: RequestEvent): WishActor | null {
    const user = event.locals.user;
    if (!user) return null;
    return {
        userId: user.userId,
        // The name Seerr knows the user by (dev-user override applied), as the create route does.
        username: getEffectiveUser(event.request, user.username || config.DEFAULT_USER),
        isAdmin: localsIsAdmin(event.locals),
        hasRequestPermission: user.hasRequestPermission === true,
    };
}

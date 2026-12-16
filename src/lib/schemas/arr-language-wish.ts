// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Per-title language wish (admin *arr tools): wire shapes of
 * /api/requests/language-wish. Internal surface only.
 */

import { z } from 'zod';

const MAX_ID = 2147483647;

/** `series` is accepted as an alias of `tv`; the stored and returned value is `tv`. */
export const WishMediaTypeSchema = z
    .enum(['movie', 'tv', 'series'])
    .transform((v): 'movie' | 'tv' => (v === 'series' ? 'tv' : v));

export const LanguageWishKeyQuerySchema = z.object({
    mediaType: WishMediaTypeSchema,
    tmdb: z.coerce.number().int().positive().max(MAX_ID),
});

export const LanguageWishBodySchema = z.object({
    mediaType: WishMediaTypeSchema,
    tmdbId: z.number().int().positive().max(MAX_ID),
    /** Seerr request id of the request just made; proves ownership for a user who is not the wish owner yet. */
    requestId: z.number().int().positive().max(MAX_ID).optional(),
    /**
     * Raw bound only: the service normalises and dedupes first, then allows one audio
     * language (empty = the server default) and MAX_WANTED_SUBTITLES subtitles.
     */
    audio: z.array(z.string().min(1).max(40)).max(20),
    subtitles: z.array(z.string().min(1).max(40)).max(20),
});
export type LanguageWishBody = z.infer<typeof LanguageWishBodySchema>;

export const LanguageWishViewSchema = z.object({
    audio: z.array(z.string()),
    subtitles: z.array(z.string()),
    requestId: z.number().int().nullable(),
    updatedAt: z.string(),
    /** The viewer owns this wish (false for an admin looking at someone else's, or an admin-set one). */
    own: z.boolean(),
    /** An admin wrote it. */
    adminSet: z.boolean(),
});
export type LanguageWishView = z.infer<typeof LanguageWishViewSchema>;

export const LanguageWishResponseSchema = z.object({
    options: z.object({
        /** Choices for the audio picker: may contain `original`. The first entry is the default. */
        audio: z.array(z.string()),
        subtitles: z.array(z.string()),
    }),
    wish: LanguageWishViewSchema.nullable(),
    /** A wish exists for this title that the viewer may not change. */
    locked: z.boolean(),
});
export type LanguageWishResponse = z.infer<typeof LanguageWishResponseSchema>;

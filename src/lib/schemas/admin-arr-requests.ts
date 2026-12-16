// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * /api/admin/arr-requests: the Seerr requests waiting for a decision, and the
 * answer to approving or declining one. Shared by the endpoints and the admin
 * Requests page so the two cannot drift.
 */

import { z } from 'zod';

export const ArrPendingRequestSchema = z.object({
    /** Seerr's request id; the path segment of approve and decline. */
    id: z.number().int().positive(),
    mediaType: z.enum(['movie', 'tv']),
    /** Null when Seerr could not be asked for the title. */
    title: z.string().nullable(),
    year: z.number().int().nullable(),
    /** Image-proxy path, never a direct Seerr or TMDB URL. */
    posterUrl: z.string().nullable(),
    /** Seasons asked for; empty for a movie or when Seerr names none. */
    seasons: z.array(z.number().int().min(0)),
    /** Empty when Seerr names no requester; the page shows a placeholder. */
    requestedBy: z.string(),
    /** Empty when Seerr gives no date. */
    requestedAt: z.string(),
    is4k: z.boolean(),
});

export const ArrPendingRequestsResponseSchema = z.object({
    items: z.array(ArrPendingRequestSchema),
    /** Seerr holds more pending requests than the newest ones listed here. */
    truncated: z.boolean(),
    /** Some titles could not be loaded in time; those rows carry no title or poster. */
    titlesIncomplete: z.boolean(),
});

/**
 * `details` tags on the problem answer of approve/decline, so the page can tell
 * "Seerr no longer holds this as pending" from "the session or the setting changed".
 */
export const ARR_REQUEST_PROBLEM = {
    missing: 'seerr_request_missing',
    notPending: 'seerr_request_not_pending',
    keyRejected: 'seerr_key_rejected',
} as const;

export const ArrRequestDecisionResponseSchema = z.object({
    id: z.number().int().positive(),
    status: z.enum(['approved', 'declined']),
});

export type ArrPendingRequest = z.infer<typeof ArrPendingRequestSchema>;
export type ArrPendingRequestsResponse = z.infer<typeof ArrPendingRequestsResponseSchema>;
export type ArrRequestDecisionResponse = z.infer<typeof ArrRequestDecisionResponseSchema>;

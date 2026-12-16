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
    /** `failed`: Seerr approved it but could not hand it on; it can be tried again. */
    status: z.enum(['pending', 'failed']),
    /**
     * The requester's language wish for this title. `custom` false: no wish stored, the
     * lists are the server default. Codes are ISO 639-1 or `original`. Absent when the
     * wishes could not be read.
     */
    language: z
        .object({
            custom: z.boolean(),
            audio: z.array(z.string()),
            subtitles: z.array(z.string()),
            /** Custom wishes only: who set it. `requester` = through this very request. */
            source: z.enum(['admin', 'requester', 'other']).optional(),
        })
        .optional()
        .describe('Language wish of the title; absent when the wishes could not be read'),
});

export const ArrPendingRequestsResponseSchema = z.object({
    items: z.array(ArrPendingRequestSchema),
    /** Seerr holds more pending requests than the newest ones listed here. */
    truncatedPending: z.boolean(),
    /** Same for the failed section. */
    truncatedFailed: z.boolean(),
    /** The failed list could not be read; the pending list above is still complete. */
    failedUnavailable: z.boolean(),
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
    /** Retry of a request that Seerr no longer holds as failed. */
    notFailed: 'seerr_request_not_failed',
    /** A server, profile, folder or season that Seerr does not offer for this request. */
    optionNotOffered: 'seerr_option_not_offered',
    /** The options were saved on the request but the approve after them failed. */
    optionsSaved: 'seerr_options_saved',
    /** A request of a kind or shape this page cannot edit (no TMDB id, unknown media type). */
    unsupported: 'seerr_request_unsupported',
} as const;

export const ArrRequestDecisionResponseSchema = z.object({
    id: z.number().int().positive(),
    status: z.enum(['approved', 'declined', 'retried']),
});

/**
 * Options an admin may change when approving. Every field is optional; a body
 * with none of them is a plain approve. Seerr must offer each chosen value:
 * the server refuses (422) one it does not.
 */
export const ArrApproveOptionsSchema = z
    .object({
    /** Series only: replaces the seasons of the request. */
    seasons: z.array(z.number().int().min(0).max(999)).max(200).optional(),
    serverId: z.number().int().min(0).optional(),
    profileId: z.number().int().min(0).optional(),
    rootFolder: z.string().min(1).max(1000).optional(),
    })
    // Strict on purpose: a misspelled option must not turn into a plain approve.
    .strict();

/** What Seerr offers for one pending request, and what it holds today. */
export const ArrRequestOptionsSchema = z.object({
    id: z.number().int().positive(),
    mediaType: z.enum(['movie', 'tv']),
    is4k: z.boolean(),
    /** The request's own values; null where Seerr falls back to the server default. */
    current: z.object({
        serverId: z.number().int().nullable(),
        profileId: z.number().int().nullable(),
        rootFolder: z.string().nullable(),
        seasons: z.array(z.number().int().min(0)),
    }),
    /** Seasons that can be on this request (series only). */
    seasons: z.array(
        z.object({
            seasonNumber: z.number().int().min(0),
            name: z.string().nullable(),
        }),
    ),
    /** Some server's details could not be loaded; placement choices may be missing. */
    serversIncomplete: z.boolean(),
    servers: z.array(
        z.object({
            id: z.number().int().min(0),
            name: z.string(),
            isDefault: z.boolean(),
            /** The server's own default profile and folder, used when the request holds none. */
            defaultProfileId: z.number().int().nullable(),
            defaultRootFolder: z.string().nullable(),
            profiles: z.array(
                z.object({
                    id: z.number().int(),
                    name: z.string(),
                    /** `any`, `original` or an ISO 639-1 code; null when Radarr/Sonarr could not say. */
                    language: z
                        .string()
                        .optional()
                        .describe('`any`, `original` or an ISO 639-1 code; absent when unknown'),
                    /** The profile favours dual-language releases (its language plus the original audio). */
                    dualLanguage: z.boolean().optional().describe('True: the profile favours dual-language releases'),
                }),
            ),
            rootFolders: z.array(z.string()),
            /** Profile to preselect for the wished language (null: keep the one in place). */
            suggestedProfileId: z.number().int().optional().describe('Absent: keep the profile in place'),
            /** A language is wished, profiles are known, and none targets it. */
            noProfileForWish: z.boolean().optional().describe('True: a language is wished and no profile targets it'),
        }),
    ),
    /** First audio language of the wish (or the server default): ISO code or `original`; null if none. */
    wishLanguage: z.string().optional().describe('Absent: the title has no stored audio wish'),
});

export type ArrApproveOptions = z.infer<typeof ArrApproveOptionsSchema>;
export type ArrRequestOptions = z.infer<typeof ArrRequestOptionsSchema>;
export type ArrPendingRequest = z.infer<typeof ArrPendingRequestSchema>;
export type ArrPendingRequestsResponse = z.infer<typeof ArrPendingRequestsResponseSchema>;
export type ArrRequestDecisionResponse = z.infer<typeof ArrRequestDecisionResponseSchema>;

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * GET /api/admin/arr-title: what Sonarr, Radarr and Seerr know about one title.
 * Shared by the endpoint and the title modal so the two cannot drift.
 */

import { z } from 'zod';

export const ArrTitleStateSchema = z.object({
    service: z.enum(['sonarr', 'radarr']),
    monitored: z.boolean(),
    qualityProfile: z.string().nullable(),
    /** Movie: the file is there. Series: at least one episode file is there. */
    hasFile: z.boolean(),
    /** Series only: episode files present / episodes in total. Null for a movie. */
    episodeFileCount: z.number().int().min(0).nullable(),
    episodeCount: z.number().int().min(0).nullable(),
    /** 0-100 while the title is being added; null when nothing (or nothing sized) is in progress. */
    progressPercent: z.number().int().min(0).max(100).nullable(),
    /** The queue could not be read, so a null progressPercent means "unknown", not "nothing in progress". */
    progressUnavailable: z.boolean(),
});

export const ArrServiceStatusSchema = z.enum([
    'ok',
    'not_found',
    'unreachable',
    'not_configured',
]);

export const ArrTitleResponseSchema = z.object({
    /** Ready-made links. A service is null when the title is unknown to it or its External URL is unset. */
    links: z.object({
        sonarr: z.string().nullable(),
        radarr: z.string().nullable(),
        seerr: z.string().nullable(),
    }),
    /** Which of Sonarr (series) or Radarr (movie) was asked, and how that went. */
    service: z.enum(['sonarr', 'radarr']),
    status: ArrServiceStatusSchema,
    /** Present only when status is 'ok'. */
    state: ArrTitleStateSchema.nullable(),
});

export type ArrTitleState = z.infer<typeof ArrTitleStateSchema>;
export type ArrServiceStatus = z.infer<typeof ArrServiceStatusSchema>;
export type ArrTitleResponse = z.infer<typeof ArrTitleResponseSchema>;

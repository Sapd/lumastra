// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * GET /api/admin/arr-drift: where Lumastra's library and Radarr/Sonarr disagree.
 * Shared by the endpoint and the admin page so the two cannot drift.
 */

import { z } from 'zod';

export const ArrDriftServiceStatusSchema = z.enum([
    'ok',
    /** Network error, timeout or 5xx. */
    'unreachable',
    /** The service answered 401/403: its API key is wrong. */
    'rejected_key',
    'not_configured',
    /** The service answered, but Lumastra's own library could not be read. */
    'library_error',
]);

export const ArrDriftItemSchema = z.object({
    /** Id inside Radarr/Sonarr. */
    arrId: z.number().int(),
    title: z.string(),
    year: z.number().int().nullable(),
    tmdbId: z.number().int().nullable(),
    tvdbId: z.number().int().nullable(),
    /** Series only: episode files Radarr/Sonarr counts. Null for a movie. */
    arrEpisodeFiles: z.number().int().min(0).nullable(),
    /** Series only: playable episodes in Lumastra. Null for a movie. */
    libraryEpisodeFiles: z.number().int().min(0).nullable(),
    /** "Open in Radarr/Sonarr"; null when the External URL is unset or unusable. */
    link: z.string().nullable(),
});

export const ArrDriftServiceReportSchema = z.object({
    service: z.enum(['radarr', 'sonarr']),
    status: ArrDriftServiceStatusSchema,
    /** Titles the service lists (all of them, matching or not). 0 unless status is 'ok'. */
    total: z.number().int().min(0),
    /** The service says there is a file, Lumastra cannot play the title. */
    missingInLumastra: z.array(ArrDriftItemSchema),
    /** Lumastra plays the title, the service lists it without a file (or with fewer episode files). */
    missingInArr: z.array(ArrDriftItemSchema),
    /** Titles that could not be compared (no usable id, no file statistics, malformed record). */
    skipped: z.number().int().min(0),
    /** Full list sizes; the arrays above are cut at a display limit. */
    missingInLumastraCount: z.number().int().min(0),
    missingInArrCount: z.number().int().min(0),
});

export const ArrDriftResponseSchema = z.object({
    generatedAt: z.string(),
    radarr: ArrDriftServiceReportSchema,
    sonarr: ArrDriftServiceReportSchema,
});

export type ArrDriftServiceStatus = z.infer<typeof ArrDriftServiceStatusSchema>;
export type ArrDriftItem = z.infer<typeof ArrDriftItemSchema>;
export type ArrDriftServiceReport = z.infer<typeof ArrDriftServiceReportSchema>;
export type ArrDriftResponse = z.infer<typeof ArrDriftResponseSchema>;

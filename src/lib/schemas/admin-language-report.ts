// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * GET /api/admin/language-report: titles whose files lack a wanted audio
 * language or a wanted subtitle language. Shared by the endpoint and the page.
 */

import { z } from 'zod';

export const LANGUAGE_REPORT_DEFAULT_LIMIT = 50;
export const LANGUAGE_REPORT_MAX_LIMIT = 100;

export const LanguageReportKindSchema = z.enum(['audio', 'subtitles', 'both', 'unchecked']);
export const LanguageReportTypeSchema = z.enum(['all', 'movie', 'tv']);

export const LanguageMissingSchema = z.object({
    /** Lowercase ISO 639-1 code. */
    language: z.string(),
    /** Series: episodes (with a file) lacking it. Movie: null. */
    units: z.number().int().min(0).nullable(),
    /** Series: labels (S01E03) of up to 5 affected episodes; the rest is units minus this length. */
    episodes: z.array(z.string()),
});

export const LanguageAxisSchema = z.object({
    /** The effective wanted languages, in preference order. */
    wanted: z.array(z.string()),
    /** The list comes from the title's own wish, not the server default. */
    fromWish: z.boolean(),
    /** missing: some wanted language is absent. unchecked: nothing missing, but files are not probed yet. */
    status: z.enum(['ok', 'missing', 'unchecked']),
    missing: z.array(LanguageMissingSchema),
    /** Why units are "not checked yet": unprobed file, untagged track, no audio stream at all. */
    uncheckedReasons: z.array(z.enum(['unprobed', 'untagged', 'no_audio_stream'])),
    /** Audio only: a wanted `original` could not be resolved (original language unknown). */
    originalUnknown: z.boolean(),
    /** Units judged: 1 for a movie, episodes with a file for a series. */
    totalUnits: z.number().int().min(0),
    /** Units whose files have not been probed yet (never counted as missing). */
    uncheckedUnits: z.number().int().min(0),
});

export const LanguageReportRowSchema = z.object({
    titleId: z.string(),
    mediaType: z.enum(['movie', 'tv']),
    title: z.string(),
    year: z.number().int().nullable(),
    tmdbId: z.number().int().nullable(),
    /** Null when no audio language is wanted for this title. */
    audio: LanguageAxisSchema.nullable(),
    subtitles: LanguageAxisSchema.nullable(),
    /** The first wanted audio language is missing. */
    missingPreferred: z.boolean(),
    /** "Open in Radarr/Sonarr"; null when the External URL is unset or the service does not know the title. */
    serviceLink: z
        .object({
            service: z.enum(['radarr', 'sonarr']),
            url: z.string().regex(/^https?:\/\//),
        })
        .nullable(),
});

export const LanguageReportResponseSchema = z.object({
    generatedAt: z.string(),
    /** Rows matching the filter (all pages). */
    total: z.number().int().min(0),
    offset: z.number().int().min(0),
    limit: z.number().int().min(1),
    rows: z.array(LanguageReportRowSchema),
    /** Titles judged (with at least one wanted language), and how many of them have unprobed files. */
    titlesChecked: z.number().int().min(0),
    titlesNotCheckedYet: z.number().int().min(0),
    /** Titles that want `original` audio whose original language is unknown. */
    titlesOriginalUnknown: z.number().int().min(0),
});

export type LanguageReportKind = z.infer<typeof LanguageReportKindSchema>;
export type LanguageReportType = z.infer<typeof LanguageReportTypeSchema>;
export type LanguageAxis = z.infer<typeof LanguageAxisSchema>;
export type LanguageReportRow = z.infer<typeof LanguageReportRowSchema>;
export type LanguageReportResponse = z.infer<typeof LanguageReportResponseSchema>;

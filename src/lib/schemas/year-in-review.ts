// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Year in review ("Wrapped"): one user's video year, as the popup cards show it.
 * Video only — music and audiobooks are not part of it.
 */

import { z } from 'zod';

const ImageRefSchema = z.object({ href: z.string().describe('Image URL') });

export const YearInReviewTitleSchema = z
    .object({
        id: z.string().describe('Internal media id (series id for shows)'),
        mediaType: z.enum(['movie', 'series']).describe('Media type'),
        title: z.string().describe('Title'),
        year: z.number().int().optional().describe('Release year'),
        images: z.object({ poster: ImageRefSchema }).describe('Poster image'),
        watchTimeMs: z.number().int().describe('Time watched in the year (ms)'),
        episodesWatched: z
            .number()
            .int()
            .optional()
            .describe('Distinct episodes watched in the year (shows only)'),
        timesFinished: z
            .number()
            .int()
            .optional()
            .describe('Times watched to the end in the year (movies only)'),
    })
    .meta({ id: 'YearInReviewTitle', description: 'A title in the year in review' });

export type YearInReviewTitle = z.infer<typeof YearInReviewTitleSchema>;

export const YearInReviewJourneyStepSchema = z
    .object({
        fromMonth: z.number().int().min(1).max(12).describe('First month (1-12)'),
        toMonth: z.number().int().min(1).max(12).describe('Last month (1-12)'),
        title: YearInReviewTitleSchema.describe('The title that led those months'),
    })
    .meta({
        id: 'YearInReviewJourneyStep',
        description: 'A stretch of the year one title led, in order',
    });

export type YearInReviewJourneyStep = z.infer<typeof YearInReviewJourneyStepSchema>;

export const YearInReviewPersonSchema = z
    .object({
        name: z.string().describe('Name as credited'),
        titleCount: z.number().int().describe("How many of the year's titles credit them"),
        titles: z
            .array(YearInReviewTitleSchema)
            .describe('Those titles, most watched first, up to 4'),
    })
    .meta({ id: 'YearInReviewPerson', description: "A person on several of the year's titles" });

export type YearInReviewPerson = z.infer<typeof YearInReviewPersonSchema>;

export const YearInReviewSchema = z
    .object({
        year: z.number().int().describe('Calendar year'),
        watchTimeMs: z.number().int().describe('Total watch time of movies and episodes (ms)'),
        titlesWatched: z.number().int().describe('Distinct movies plus distinct episodes watched'),
        moviesWatched: z.number().int().describe('Distinct movies watched'),
        episodesWatched: z.number().int().describe('Distinct episodes watched'),
        topShows: z.array(YearInReviewTitleSchema).describe('Most-watched shows, up to 5'),
        topMovies: z.array(YearInReviewTitleSchema).describe('Most-watched movies, up to 3'),
        journey: z
            .array(YearInReviewJourneyStepSchema)
            .describe('The title that led each stretch of the year, in order'),
        topGenres: z
            .array(
                z.object({
                    name: z.string().describe('Genre name (English)'),
                    genreId: z
                        .number()
                        .int()
                        .optional()
                        .describe('TMDB genre id, for a name in the client language'),
                    percentage: z.number().describe('Share of watch time (%)'),
                }),
            )
            .describe('Top genres, up to 3'),
        peakWeekday: z
            .number()
            .int()
            .min(0)
            .max(6)
            .optional()
            .describe('Busiest weekday, 0 = Sunday'),
        peakHour: z.number().int().min(0).max(23).optional().describe('Busiest hour (0-23)'),
        typicalWindow: z
            .object({
                start: z
                    .string()
                    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
                    .describe('HH:MM'),
                end: z
                    .string()
                    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
                    .describe('HH:MM'),
            })
            .optional()
            .describe('When viewing usually starts (10th to 90th percentile)'),
        longestStreakDays: z
            .number()
            .int()
            .describe('Longest run of days with viewing, inside the year'),
        bingeDays: z.number().int().describe('Days of the year with 3+ hours of one series'),
        bingeRecord: z
            .object({
                title: YearInReviewTitleSchema.describe('The series'),
                episodes: z.number().int().describe('Distinct episodes watched that day'),
                date: z
                    .string()
                    .regex(/^\d{4}-\d{2}-\d{2}$/)
                    .describe('The day (YYYY-MM-DD, server timezone)'),
            })
            .optional()
            .describe('The day with the most episodes of one series (3 or more)'),
        finishedShows: z
            .object({
                count: z.number().int().describe('Series finished'),
                titles: z
                    .array(YearInReviewTitleSchema)
                    .describe('The most recently finished, up to 6'),
            })
            .optional()
            .describe('Series with every episode on the server now watched, the last in the year'),
        abandonedShows: z
            .array(
                z.object({
                    title: YearInReviewTitleSchema.describe('The series'),
                    episodesWatched: z.number().int().describe('Episodes watched'),
                    episodesTotal: z.number().int().describe('Episodes on the server'),
                }),
            )
            .describe('Series dropped early (half or less, 6+ episodes, idle 60 days), up to 3'),
        favoriteActor: YearInReviewPersonSchema.optional().describe(
            "The actor in the most of the year's titles (top-billed, 3 or more)",
        ),
        favoriteDirector: YearInReviewPersonSchema.optional().describe(
            "The director of the most of the year's movies (2 or more)",
        ),
        decades: z
            .object({
                shares: z
                    .array(
                        z.object({
                            decade: z.number().int().describe('First year of the decade'),
                            percentage: z
                                .number()
                                .describe("Share of the year's watch time (%), at least 1"),
                        }),
                    )
                    .describe('Every decade watched, oldest first'),
                topDecade: z.number().int().describe('The decade with the most watch time'),
                oldest: YearInReviewTitleSchema.optional().describe(
                    'The oldest title watched; absent when all share one release year',
                ),
                newest: YearInReviewTitleSchema.optional().describe(
                    'The newest title watched; absent when all share one release year',
                ),
            })
            .optional()
            .describe('Watch time by release decade (needs 3+ titles with a year)'),
    })
    .meta({ id: 'YearInReview', description: "A user's year of video viewing" });

export type YearInReview = z.infer<typeof YearInReviewSchema>;

export const YearInReviewResponseSchema = z
    .object({
        year: z
            .number()
            .int()
            .optional()
            .describe('The year on offer; absent outside December and January'),
        dismissed: z.boolean().describe('The user chose "Don\'t show again" for this year'),
        review: YearInReviewSchema.optional().describe(
            'Absent outside the window or when the year has too little viewing',
        ),
    })
    .meta({ id: 'YearInReviewResponse', description: 'Year in review for the current user' });

export type YearInReviewResponse = z.infer<typeof YearInReviewResponseSchema>;

export const YearInReviewDismissalBodySchema = z
    .object({ year: z.number().int().min(2000).max(2099).describe('Year to dismiss') })
    .meta({ id: 'YearInReviewDismissalBody' });

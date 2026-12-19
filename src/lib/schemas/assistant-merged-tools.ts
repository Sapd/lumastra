// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Argument schemas of the merged assistant tools (2026-12-16).
 *
 * Each schema is both the parameter definition the model sees and the runtime
 * validator for its tool call. They stay flat and inline, like the schemas in
 * `assistant-tools.ts`: no shared `$ref`s.
 *
 * @module schemas/assistant-merged-tools
 */

import { z } from 'zod';

const mediaType = () => z.enum(['movie', 'tv']);
const year = () => z.number().int().min(1880).max(2100);
const title = () => z.string().min(1).max(200);
const limit = (what: string) => z.number().int().min(1).max(50).optional().describe(`Max ${what}.`);

/** One title the user named, as the write tools resolve it. */
const titleTarget = {
    title: title().describe('Title, as a tool returned it.'),
    year: year().optional().describe('Release year, for remakes.'),
    mediaType: mediaType().optional(),
} as const;

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export const SEARCH_MEDIA_SORTS = [
    'rating',
    'rt_rating',
    'rt_audience_score',
    'imdb_rating',
    'newest_added',
    'oldest_added',
    'longest',
    'shortest',
] as const;

/** What `search_media` can search in one call. */
export const SEARCH_MEDIA_KINDS = ['movie', 'series', 'episode', 'person'] as const;
export type SearchMediaKind = (typeof SEARCH_MEDIA_KINDS)[number];

export const searchMediaArgsSchema = z.object({
    query: z
        .string()
        .min(1)
        .max(400)
        .optional()
        .describe(
            'A title, theme, mood or "like <title>". Never a negation. Omit to filter the WHOLE library.',
        ),
    queries: z
        .array(z.string().max(200))
        .max(6)
        .optional()
        .describe(
            'Up to 6 searches in ONE call. Vague request: first use your own knowledge (titles, actors, plot words).',
        ),
    kinds: z
        .array(z.enum(SEARCH_MEDIA_KINDS))
        .optional()
        .describe(
            'Default movie + series. episode: title/plot words, watched or not. person: queries are cast/crew names.',
        ),
    series: z.string().optional().describe('Series name.'),
    season: z.number().int().optional(),
    episode: z.number().int().optional(),
    mediaType: mediaType().optional(),
    person: z
        .string()
        .min(2)
        .max(80)
        .optional()
        .describe('Actor or director. "Cast of Y": get_details(Y), then one search per actor.'),
    keywords: z
        .array(z.string().min(2).max(60))
        .min(1)
        .max(8)
        .optional()
        .describe(
            'ENGLISH tags with synonyms, e.g. ["whodunit","murder mystery"]. Few hits: also use query.',
        ),
    genres: z
        .array(z.string().min(2).max(40))
        .min(1)
        .max(6)
        .optional()
        .describe(
            'English genres; any match counts. "Kinderserien" → ["Kids","Family","Animation"], mediaType tv.',
        ),
    excludeGenres: z
        .array(z.string().min(2).max(40))
        .min(1)
        .max(6)
        .optional()
        .describe('"Not horror" → ["Horror"].'),
    minYear: year().optional().describe('Release year, not date added.'),
    maxYear: year().optional(),
    minRuntimeMinutes: z.number().int().min(1).max(1000).optional(),
    maxRuntimeMinutes: z.number().int().min(1).max(1000).optional().describe('Minutes.'),
    minImdbRating: z.number().min(0).max(10).optional().describe('IMDb, 0-10.'),
    minRtRating: z
        .number()
        .int()
        .min(0)
        .max(100)
        .optional()
        .describe('Rotten Tomatoes CRITICS, 0-100 ("acclaimed" ≈ 90).'),
    minRtAudienceScore: z
        .number()
        .int()
        .min(0)
        .max(100)
        .optional()
        .describe('Rotten Tomatoes AUDIENCE, percent 0-100.'),
    maxAgeRating: z
        .number()
        .int()
        .min(0)
        .max(21)
        .optional()
        .describe('SURE it suits children (a genre tag is not): 6 or 12. Unrated left out.'),
    addedWithinDays: z
        .number()
        .int()
        .min(1)
        .max(3650)
        .optional()
        .describe('"What is new": added to the library in the last N days.'),
    watched: z.boolean().optional().describe('false = not yet watched by the user.'),
    unwatchedBy: z
        .array(z.string().min(1).max(80))
        .min(1)
        .max(4)
        .optional()
        .describe('Usernames who must not have seen it.'),
    sortBy: z
        .enum(SEARCH_MEDIA_SORTS)
        .optional()
        .describe('Needed for "the best / longest / newest". Ignored with query.'),
    limit: limit('titles'),
});
export type SearchMediaArgs = z.infer<typeof searchMediaArgsSchema>;

export const searchMusicMergedArgsSchema = z.object({
    mode: z
        .enum(['search', 'top', 'picks', 'vibe'])
        .describe(
            'search = by NAME; top = most played; picks = personal (plain "recommend music"); vibe = by SOUND.',
        ),
    query: z
        .string()
        .min(1)
        .max(400)
        .optional()
        .describe(
            'search: the name. vibe: the SOUND in English ("calm solo piano"), never a mood, genre or decade.',
        ),
    period: z
        .enum(['7d', '30d', '90d', '1y', 'all'])
        .optional()
        .describe('For top. Default all-time: say so.'),
    limit: limit('entries'),
});
export type SearchMusicMergedArgs = z.infer<typeof searchMusicMergedArgsSchema>;

export const searchBooksMergedArgsSchema = z.object({
    query: z.string().min(1).max(200).describe('Title, author or series.'),
    kind: z
        .enum(['audiobook', 'book', 'any'])
        .optional()
        .describe('book = e-books, manga, comics. Default any.'),
});
export type SearchBooksMergedArgs = z.infer<typeof searchBooksMergedArgsSchema>;

export const getDetailsMergedArgsSchema = z.object({
    title: title().describe('In the user’s wording.'),
    year: year().optional(),
    mediaType: mediaType().optional(),
    includeEpisodes: z
        .boolean()
        .optional()
        .describe('Series: episodes and which the user has left to watch.'),
    season: z.number().int().min(0).max(100).optional().describe('Only this season.'),
});
export type GetDetailsMergedArgs = z.infer<typeof getDetailsMergedArgsSchema>;

export const similarToArgsSchema = z.object({
    ...titleTarget,
    n: z.number().int().min(1).max(50).optional().describe('How many (default 8).'),
    maxRuntimeMinutes: z.number().int().min(10).max(600).optional().describe('Max minutes.'),
    started: z.boolean().optional().describe('Only started, unfinished ones.'),
});
export type SimilarToArgs = z.infer<typeof similarToArgsSchema>;

export const getHistoryArgsSchema = z.object({
    kind: z
        .enum(['continue', 'recent', 'stats', 'shared'])
        .describe('continue = unfinished; recent; stats = totals, habits.'),
    progress: z
        .enum(['nearly_finished', 'abandoned'])
        .optional()
        .describe('For continue. Default nearly_finished.'),
    mediaType: mediaType().optional(),
    period: z
        .union([
            z.enum(['7d', '30d', '90d', 'all']),
            z.string().regex(/^year:20\d{2}$/, 'Use year:YYYY, e.g. year:2026'),
        ])
        .optional()
        .describe('For stats: 7d/30d/90d (ROLLING), year:YYYY ("this year"), all. Never relabel.'),
    username: z.string().min(1).max(80).optional().describe('For shared: their exact username.'),
    limit: limit('entries'),
});
export type GetHistoryArgs = z.infer<typeof getHistoryArgsSchema>;

export const getListsArgsSchema = z.object({
    kind: z
        .enum([
            'watchlist',
            'playlists',
            'playlist_items',
            'ratings',
            'requests',
            'libraries',
            'curated',
            'curated_items',
        ])
        .describe('playlists = names; playlist_items / curated_items = ONE list (pass name).'),
    name: z.string().min(1).max(120).optional().describe('Playlist or curated list name.'),
    mediaType: mediaType().optional(),
    minRating: z.number().int().min(1).max(10).optional().describe('For ratings, 1-10.'),
    limit: limit('entries'),
});
export type GetListsArgs = z.infer<typeof getListsArgsSchema>;

export const tvGuideArgsSchema = z.object({
    query: z.string().min(1).max(120).optional().describe('"When is X on". Omit for what is on.'),
    queries: z
        .array(z.string().max(120))
        .max(6)
        .optional()
        .describe('Up to 6 searches in ONE call.'),
    channel: z.string().min(1).max(120).optional(),
    atTime: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM')
        .optional()
        .describe('24-hour HH:MM ("tonight" → "20:15"). Without it: RIGHT NOW.'),
    daysAhead: z.number().int().min(0).max(6).optional().describe('0 today, 1 tomorrow, max 6.'),
});
export type TvGuideArgs = z.infer<typeof tvGuideArgsSchema>;

export const checkAvailabilityMergedArgsSchema = z.object({
    title: title().optional().describe('The named title (with upcoming: that series).'),
    year: year().optional(),
    upcoming: z.boolean().optional().describe('true = upcoming EPISODE air dates instead.'),
    days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .optional()
        .describe('With upcoming: days ahead, default 7, max 90.'),
    onlyMyShows: z
        .boolean()
        .optional()
        .describe(
            'With upcoming, no title: "my series" in ONE call; adds unwatched episodes of the last 14 days.',
        ),
});
export type CheckAvailabilityMergedArgs = z.infer<typeof checkAvailabilityMergedArgsSchema>;

export const seriesProgressArgsSchema = z.object({
    series: title().optional(),
    seriesId: z
        .string()
        .min(1)
        .max(80)
        .optional()
        .describe('Series "ref" from a tool result ("1100:series"), or its id.'),
    season: z.number().int().min(1).max(100).optional(),
    episode: z.number().int().min(1).max(2000).optional(),
});
export type SeriesProgressArgs = z.infer<typeof seriesProgressArgsSchema>;

export const listPeopleAndDevicesArgsSchema = z.object({});
export type ListPeopleAndDevicesArgs = z.infer<typeof listPeopleAndDevicesArgsSchema>;

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

export const showCardsArgsSchema = z.strictObject({
    refs: z
        .array(z.string().min(3).max(80))
        .min(1)
        .max(50)
        .describe('"ref" values from tool results of THIS answer, best first.'),
    layout: z.enum(['carousel', 'list']).optional(),
    title: z.string().max(80).optional().describe('Short heading.'),
});
export type ShowCardsArgs = z.infer<typeof showCardsArgsSchema>;

export const suggestFollowupsArgsSchema = z.strictObject({
    chips: z
        .array(z.string().min(1).max(200))
        .min(1)
        .max(6)
        .describe('Up to 4, max 60 characters each, plain text.'),
});
export type SuggestFollowupsArgs = z.infer<typeof suggestFollowupsArgsSchema>;

export const NAVIGATE_ROUTES = [
    '/',
    '/browse',
    '/livetv',
    '/music',
    '/audiobooks',
    '/playlists',
    '/my',
    '/my-stats',
    '/settings',
    '/settings/account',
    '/settings/sessions',
    '/settings/connections',
    '/settings/display',
    '/settings/privacy',
    '/settings/assistant',
    '/settings/playback',
    '/settings/subtitles',
    '/device',
    '/rate',
] as const;

/**
 * `app_help`: how to do something in the app itself. `topic` is one of the ids
 * the tool's description lists for this caller; anything else answers with the
 * list of topics the caller has.
 */
export const appHelpArgsSchema = z.strictObject({
    topic: z.string().min(1),
});
export type AppHelpArgs = z.infer<typeof appHelpArgsSchema>;

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export const playArgsSchema = z
    .strictObject({
        ...titleTarget,
        title: title().optional().describe('Title, as a tool returned it.'),
        episodeId: z
            .string()
            .max(50)
            .optional()
            .describe('Episode ref from search_media, instead of title.'),
        device: z
            .string()
            .min(1)
            .max(128)
            .optional()
            .describe('Name or id of ANOTHER device. Omit to play here.'),
    })
    .refine((args) => args.title !== undefined || args.episodeId !== undefined, {
        message: 'Give a title or an episodeId.',
    });
export type PlayArgs = z.infer<typeof playArgsSchema>;

const titleTargetSchema = z.strictObject({ ...titleTarget });
const items = () => z.array(titleTargetSchema).min(1).max(20).describe('Max 20.');

export const editWatchlistArgsSchema = z.strictObject({
    op: z.enum(['add', 'remove']),
    items: items(),
});
export type EditWatchlistArgs = z.infer<typeof editWatchlistArgsSchema>;

export const markWatchedItemsArgsSchema = z.strictObject({
    items: items(),
    watched: z.boolean().describe('false = unwatched.'),
});
export type MarkWatchedItemsArgs = z.infer<typeof markWatchedItemsArgsSchema>;

export const setRatingMergedArgsSchema = z.strictObject({
    ...titleTarget,
    rating: z
        .number()
        .int()
        .min(1)
        .max(10)
        .nullable()
        .describe('1-10 (never percent or stars). null removes the rating.'),
});
export type SetRatingMergedArgs = z.infer<typeof setRatingMergedArgsSchema>;

export const createRequestMergedArgsSchema = z.strictObject({ ...titleTarget });
export type CreateRequestMergedArgs = z.infer<typeof createRequestMergedArgsSchema>;

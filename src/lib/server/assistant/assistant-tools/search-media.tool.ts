// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `search_media`: the one way to find movies and series.
 *
 * Merges the former search_library, find_media, browse_by_genre,
 * browse_by_keyword and find_by_person. Those are still the implementations;
 * this tool only decides which one answers the call:
 *
 * 1. `person`   → find_by_person   ┐ candidate searches: the filters a row
 * 2. `keywords` → browse_by_keyword ├ can decide are applied to the returned
 * 3. `query`    → search_library    ┘ candidates, the rest is reported
 * 4. only `genres` → browse_by_genre
 * 5. otherwise  → find_media (filters and sorting in SQL)
 *
 * `query` together with sortBy / addedWithinDays / maxAgeRating goes to 5 and
 * the result says the text was not used. No argument is ever dropped silently.
 *
 * @module server/assistant/assistant-tools/search-media.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    searchMediaArgsSchema,
    type SearchMediaArgs,
} from '../../../schemas/assistant-merged-tools.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import { browseByGenreTool } from './browse-by-genre.tool.js';
import { browseByKeywordTool } from './browse-by-keyword.tool.js';
import { findByPersonTool } from './find-by-person.tool.js';
import { findMediaTool } from './find-media.tool.js';
import { searchLibraryTool } from './search-library.tool.js';
import { searchAccessBoundary } from '../../utils/search-access-context.js';
import { splitSeriesEpisodeQuery } from '../../utils/series-episode-query.js';
import { searchEpisodesBySeriesAndTitle } from '../../database/queries/episode-search.queries.js';
import { compactMediaSummary, toMediaSummary } from './media-summary.js';
import { episodeForModel, toEpisodeRow } from './episode-row.js';
import { nameMatchFields, titleMatchesName } from './name-match.js';
import { clampLimit, maxResults, parseSummary } from './merged-helpers.js';
import { resultCounts } from './result-counts.js';
import {
    broadSearch,
    collectQueries,
    impliedMediaType,
    planBroadSearch,
    unusedEpisodeArgs,
} from './search-media-broad.js';
import { untrustedInline } from './untrusted-text.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

const DEFAULT_LIMIT = 10;
/** How many candidates to fetch before filtering them down. */
const CANDIDATE_POOL = 40;

type PageFilter = { name: string; keep: (row: AssistantMovieRow) => boolean };

function yearOf(row: AssistantMovieRow): number | null {
    return toMediaSummary(row).year ?? null;
}

/** The filters that can be decided from a returned row. */
function pageFilters(args: SearchMediaArgs): PageFilter[] {
    const filters: PageFilter[] = [];
    const num = (value: unknown): number | null =>
        value === null || value === undefined ? null : Number(value);
    if (args.minYear !== undefined) {
        const min = args.minYear;
        filters.push({ name: 'minYear', keep: (r) => (yearOf(r) ?? -Infinity) >= min });
    }
    if (args.maxYear !== undefined) {
        const max = args.maxYear;
        filters.push({ name: 'maxYear', keep: (r) => (yearOf(r) ?? Infinity) <= max });
    }
    if (args.minRuntimeMinutes !== undefined) {
        const min = args.minRuntimeMinutes;
        filters.push({
            name: 'minRuntimeMinutes',
            keep: (r) => (num(r.runtime_minutes) ?? -Infinity) >= min,
        });
    }
    if (args.maxRuntimeMinutes !== undefined) {
        const max = args.maxRuntimeMinutes;
        filters.push({
            name: 'maxRuntimeMinutes',
            keep: (r) => (num(r.runtime_minutes) ?? Infinity) <= max,
        });
    }
    if (args.minImdbRating !== undefined) {
        const min = args.minImdbRating;
        filters.push({
            name: 'minImdbRating',
            keep: (r) => (num(r.imdb_rating) ?? -Infinity) >= min,
        });
    }
    if (args.minRtRating !== undefined) {
        const min = args.minRtRating;
        filters.push({ name: 'minRtRating', keep: (r) => (num(r.rt_rating) ?? -Infinity) >= min });
    }
    if (args.minRtAudienceScore !== undefined) {
        const min = args.minRtAudienceScore;
        filters.push({
            name: 'minRtAudienceScore',
            keep: (r) => (num(r.rt_audience_score) ?? -Infinity) >= min,
        });
    }
    if (args.watched !== undefined) {
        const want = args.watched;
        filters.push({ name: 'watched', keep: (r) => Boolean(r.watched) === want });
    }
    const lower = (list: string[] | undefined): string[] =>
        (list ?? []).map((g) => g.toLowerCase());
    const wanted = lower(args.genres);
    const excluded = lower(args.excludeGenres);
    if (wanted.length > 0 || excluded.length > 0) {
        const genresOf = (r: AssistantMovieRow): string[] => lower(toMediaSummary(r).genres);
        if (wanted.length > 0) {
            filters.push({
                name: 'genres',
                keep: (r) => genresOf(r).some((g) => wanted.includes(g)),
            });
        }
        if (excluded.length > 0) {
            filters.push({
                name: 'excludeGenres',
                keep: (r) => !genresOf(r).some((g) => excluded.includes(g)),
            });
        }
    }
    return filters;
}

/** Filters that need SQL over the whole library; a page of candidates cannot honour them. */
const WHOLE_LIBRARY_ONLY = ['maxAgeRating', 'addedWithinDays', 'unwatchedBy', 'sortBy'] as const;

type CandidateSource = 'query' | 'person' | 'keywords';

/**
 * The three searches that return CANDIDATES (text, person, tags): fetch a
 * pool, apply every filter a returned row can decide, and tell the model
 * exactly which arguments had no effect. Nothing the model passed is dropped
 * silently: an argument is either applied or named in `filtersNotApplied`.
 */
async function candidateSearch(
    source: CandidateSource,
    args: SearchMediaArgs,
    ctx: AssistantToolContext,
): Promise<AssistantToolExecuteResult> {
    const limit = clampLimit(ctx, args.limit, DEFAULT_LIMIT);
    const filters = pageFilters(args);
    const pool = filters.length > 0 ? Math.max(limit, CANDIDATE_POOL) : limit;
    const found =
        source === 'person'
            ? await findByPersonTool.execute(
                  { person: args.person!, mediaType: args.mediaType, limit: pool },
                  ctx,
              )
            : source === 'keywords'
              ? await browseByKeywordTool.execute(
                    { keywords: args.keywords!, mediaType: args.mediaType, limit: pool },
                    ctx,
                )
              : await searchLibraryTool.execute(
                    { query: args.query!, mediaType: args.mediaType, limit: pool },
                    ctx,
                );
    const candidates = found.media ?? [];
    const media = candidates.filter((row) => filters.every((f) => f.keep(row))).slice(0, limit);

    // Only one of person / keywords / query drives a search; the others, and
    // the whole-library filters, had no effect here.
    const notApplied: string[] = [];
    if (source === 'person' && args.keywords) notApplied.push('keywords');
    if (source !== 'query' && args.query) notApplied.push('query');
    for (const name of WHOLE_LIBRARY_ONLY) if (args[name] !== undefined) notApplied.push(name);

    const summary: Record<string, unknown> = {
        ...resultCounts(media.length, limit),
        results: media.map(compactMediaSummary),
    };
    if (media.length === 0) {
        summary.note =
            filters.length > 0 && candidates.length > 0
                ? `No title passes the filters (${candidates.length} matches were removed by them). That does NOT mean the library lacks them.`
                : 'No matching titles in the accessible library.';
    }
    // The similarity search was down and the backend answered from keywords.
    const foundSummary = parseSummary(found);
    if (foundSummary && typeof foundSummary === 'object') {
        const { searchMode, keywordFallbackNote } = foundSummary as Record<string, unknown>;
        if (searchMode !== undefined) summary.searchMode = searchMode;
        if (keywordFallbackNote !== undefined) summary.keywordFallbackNote = keywordFallbackNote;
    }
    // Was the title the user NAMED found? Only a text query is a name.
    if (source === 'query' && args.query)
        Object.assign(summary, nameMatchFields(args.query, candidates, ctx));
    // The title the user NAMED can be the very row a filter removed: "an anime like
    // X that I have not seen" with watched:false drops X itself. Say it IS here.
    if (source === 'query' && args.query && filters.length > 0) {
        const inLibrary = candidates
            .filter((row) => !media.includes(row) && titleMatchesName(args.query!, row))
            .slice(0, 3);
        if (inLibrary.length > 0) {
            summary.namedTitleInLibrary = inLibrary.map((row) => ({
                title: row.title,
                mediaType: toMediaSummary(row).mediaType,
                watched: Boolean(row.watched),
            }));
            summary.namedTitleNote = `"${untrustedInline(args.query, 80)}" IS in the library (listed above); the filters only removed it from "results". Never say it is missing: say it is there and, when watched is true, that the user has seen it.`;
        }
    }
    if (filters.length > 0) {
        summary.filtersApplied = filters.map((f) => f.name);
        summary.filterNote = `The filters were applied to the ${candidates.length} best ${source} matches, not to the whole library. If too few are left, search again with filters only (no ${source}).`;
    }
    if (notApplied.length > 0) {
        summary.filtersNotApplied = notApplied;
        summary.notAppliedNote = `${notApplied.join(', ')} cannot be combined with ${source} and had NO effect on these results. Say so, or search again without ${source}.`;
    }
    return { summaryForModel: JSON.stringify(summary), media };
}

const ONLY_GENRE_KEYS = new Set(['genres', 'mediaType', 'limit']);

export const searchMediaTool: AssistantTool<SearchMediaArgs> = {
    name: ASSISTANT_TOOL_NAMES.SEARCH_MEDIA,
    description:
        'Find movies, series, episodes and people. query/queries = title or meaning; person = actor or director; keywords = tags; none = filter and sort the WHOLE library. kinds adds episode, person. The result names any argument that had no effect: tell the user.',
    argsSchema: searchMediaArgsSchema,

    async execute(
        input: SearchMediaArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        const result = await route(input, ctx);
        // The broad branch reports unused episode arguments itself.
        const unused = planBroadSearch(input) ? [] : unusedEpisodeArgs(input);
        if (unused.length === 0) return result;
        const summary = parseSummary(result);
        if (!summary || typeof summary !== 'object') return result;
        const body = summary as Record<string, unknown>;
        const already = Array.isArray(body.filtersNotApplied) ? body.filtersNotApplied : [];
        return {
            ...result,
            summaryForModel: JSON.stringify({
                ...body,
                filtersNotApplied: [...new Set([...already, ...unused])],
                notAppliedNote: `${unused.join(', ')} only apply to episodes, and episodes were not searched: they had NO effect. Say so, or add kinds "episode".`,
            }),
        };
    },
};

/**
 * A short name that no movie or series carries may be an EPISODE title ("Theo"
 * is a Stromberg episode). The model left `kinds` out, so episodes were not
 * searched, and the name note would tell it the title is not in the library.
 * Search titles and episodes together then, and answer with that when an
 * episode carries the name. Only on a miss: a found title costs nothing extra.
 */
/** Trigram similarity from which a misspelled name counts as that title. */
export const TYPO_CORRECTION_SIMILARITY = 0.4;

/**
 * A name no title carries may be a light typo ("feuerzangenbwle"). The typo
 * search knows the closest title in the library; when it is close, search
 * that title instead and tell the model so, rather than letting it say the
 * title is missing. Only on a name miss, only for a short title-like query.
 */
async function withTypoCorrection(
    input: SearchMediaArgs,
    args: SearchMediaArgs,
    titles: AssistantToolExecuteResult,
    ctx: AssistantToolContext,
): Promise<AssistantToolExecuteResult | null> {
    const query = args.query;
    if (!query || input.kinds !== undefined) return null;
    const summary = parseSummary(titles);
    if (!summary || typeof summary !== 'object') return null;
    if ((summary as Record<string, unknown>).exactNameMatch !== false) return null;
    let corrected: string | undefined;
    try {
        // Lazy: the search queries pull in the whole search config.
        const { searchMediaTrigram } = await import('../../database/queries/search.queries.js');
        const hits = await searchMediaTrigram(ctx.sql, query, searchAccessBoundary(ctx.accessCtx), {
            limit: 3,
            mediaTypes: args.mediaType ? [args.mediaType] : ['movie', 'tv'],
            availableOnly: true,
        });
        const best = hits
            .filter((hit) => (hit.fuzzy_similarity ?? 0) >= TYPO_CORRECTION_SIMILARITY)
            .sort((a, b) => (b.fuzzy_similarity ?? 0) - (a.fuzzy_similarity ?? 0))[0];
        corrected = best?.fuzzy_title ?? undefined;
    } catch (error) {
        ctx.logger?.warn('search_media: typo lookup failed', {
            error: error instanceof Error ? error.name : 'unknown',
        });
        return null;
    }
    if (!corrected || corrected.toLowerCase() === query.toLowerCase()) return null;
    const again = await candidateSearch('query', { ...args, query: corrected }, ctx);
    const body = parseSummary(again);
    if (
        !body ||
        typeof body !== 'object' ||
        (body as Record<string, unknown>).exactNameMatch === false
    )
        return null;
    return {
        ...again,
        summaryForModel: JSON.stringify({
            ...(body as Record<string, unknown>),
            correctedFrom: untrustedInline(query, 80),
            correctedTo: untrustedInline(corrected, 80),
            correctionNote: `"${untrustedInline(query, 80)}" is a misspelling of "${untrustedInline(corrected, 80)}", which IS in the library: these are its results. Answer about it; mention the correction in a few words at most.`,
        }),
    };
}

/**
 * A name made of a series plus an episode title ("theo stromberg", "stromberg
 * theo"): no title carries it, but the episode "Theo" of "Stromberg" does. The
 * similarity search answers such a text with whatever series it is closest to
 * and the name note then says the title is missing, so look for the episode
 * first. Only on a name miss, only for two or more words: one indexed query.
 */
async function withSeriesEpisodeTitle(
    input: SearchMediaArgs,
    query: string,
    titles: AssistantToolExecuteResult,
    ctx: AssistantToolContext,
): Promise<AssistantToolExecuteResult | null> {
    if (input.kinds !== undefined || input.mediaType !== undefined) return null;
    if (splitSeriesEpisodeQuery(query).length === 0) return null;
    const summary = parseSummary(titles);
    if (!summary || typeof summary !== 'object') return null;
    const body = summary as Record<string, unknown>;
    if (body.exactNameMatch !== false) return null;
    const limit = Math.min(clampLimit(ctx, input.limit, DEFAULT_LIMIT), 5);
    let rows: AssistantMovieRow[];
    try {
        const hits = await searchEpisodesBySeriesAndTitle(
            ctx.sql,
            query,
            searchAccessBoundary(ctx.accessCtx),
            { userId: ctx.userId, limit },
        );
        rows = hits.map(toEpisodeRow);
    } catch (error) {
        // The title answer stands on its own: a failed extra look never costs it.
        ctx.logger?.warn('search_media: series + episode lookup failed', {
            error: error instanceof Error ? error.name : 'unknown',
        });
        return null;
    }
    if (rows.length === 0) return null;
    const { exactNameMatch: _match, nameNote: _note, ...rest } = body;
    return {
        ...titles,
        summaryForModel: JSON.stringify({
            ...rest,
            episodes: {
                ...resultCounts(rows.length, limit),
                results: rows.map((row) => episodeForModel(row, [])),
            },
            episodeNote: `"${untrustedInline(query, 80)}" is a series name plus an episode title: the episode(s) in "episodes" match it and ARE in the library. Answer with that episode (series, SxEy, title), not with the series alone, and do not say the title is missing.`,
        }),
        // The episode first: it is the answer; the series results follow.
        media: [...rows, ...(titles.media ?? [])],
    };
}

async function withEpisodesOnNameMiss(
    input: SearchMediaArgs,
    query: string,
    titles: AssistantToolExecuteResult,
    ctx: AssistantToolContext,
): Promise<AssistantToolExecuteResult | null> {
    if (input.kinds !== undefined || input.mediaType !== undefined) return null;
    const summary = parseSummary(titles);
    if (!summary || typeof summary !== 'object') return null;
    const body = summary as Record<string, unknown>;
    if (body.exactNameMatch !== false) return null;
    // Episodes only: the title search above already ran.
    const episodeArgs: SearchMediaArgs = {
        ...input,
        query,
        queries: undefined,
        kinds: ['episode'],
    };
    const plan = planBroadSearch(episodeArgs);
    if (!plan) return null;
    let found: AssistantToolExecuteResult;
    try {
        found = await broadSearch(episodeArgs, plan, ctx, candidateSearch);
    } catch (error) {
        // The title answer stands on its own: a failed extra look never costs it.
        ctx.logger?.warn('search_media: episode fallback failed', {
            error: error instanceof Error ? error.name : 'unknown',
        });
        return null;
    }
    const named = (found.media ?? []).filter(
        (row) => row.episode?.title && titleMatchesName(query, { title: row.episode.title }),
    );
    if (named.length === 0) return null;
    const { exactNameMatch: _match, nameNote: _note, ...rest } = body;
    const episodes = (parseSummary(found) as Record<string, unknown> | null)?.episodes;
    return {
        ...titles,
        summaryForModel: JSON.stringify({
            ...rest,
            episodes,
            episodeNote: `No movie or series is named "${untrustedInline(query, 80)}", but an episode is: it is in the library. Answer with that episode.`,
        }),
        media: [...(titles.media ?? []), ...(found.media ?? [])],
    };
}

async function route(
    input: SearchMediaArgs,
    ctx: AssistantToolContext,
): Promise<AssistantToolExecuteResult> {
    {
        // Several candidate searches, episodes or people: the broad branch.
        const plan = planBroadSearch(input);
        if (plan) return broadSearch(input, plan, ctx, candidateSearch);
        // One plain search. `queries` holding a single entry is that entry.
        const [only] = collectQueries(input);
        const {
            queries: _queries,
            kinds: _kinds,
            series: _series,
            season: _season,
            episode: _episode,
            ...single
        } = input;
        const args: SearchMediaArgs = {
            ...single,
            query: only,
            mediaType: impliedMediaType(input),
        };
        if (args.person) return candidateSearch('person', args, ctx);
        if (args.keywords) return candidateSearch('keywords', args, ctx);

        // A text search ranks by meaning; it cannot sort, and it cannot see
        // when a title was added or its age rating. When the model asks for
        // one of those TOGETHER with a query, the filter is what the user
        // asked for ("the newest", "for children"): answer that from the whole
        // library and say that the text was not used.
        const queryDropped =
            args.query !== undefined &&
            (args.maxAgeRating !== undefined ||
                args.addedWithinDays !== undefined ||
                args.sortBy !== undefined);
        if (args.query && !queryDropped) {
            const titles = await candidateSearch('query', args, ctx);
            return (
                (await withSeriesEpisodeTitle(input, args.query, titles, ctx)) ??
                (await withTypoCorrection(input, args, titles, ctx)) ??
                (await withEpisodesOnNameMiss(input, args.query, titles, ctx)) ??
                titles
            );
        }

        const given = Object.entries(args)
            .filter(([, value]) => value !== undefined)
            .map(([key]) => key);
        if (args.genres && given.every((key) => ONLY_GENRE_KEYS.has(key))) {
            return browseByGenreTool.execute(
                {
                    genres: args.genres,
                    mediaType: args.mediaType,
                    limit: clampLimit(ctx, args.limit, DEFAULT_LIMIT),
                },
                ctx,
            );
        }

        const {
            unwatchedBy,
            query: _query,
            person: _person,
            keywords: _keywords,
            ...filters
        } = args;
        const result = await findMediaTool.execute(
            {
                ...filters,
                unwatchedByUsername: unwatchedBy?.[0],
                limit: clampLimit(ctx, args.limit, DEFAULT_LIMIT, maxResults(ctx)),
            },
            ctx,
        );
        const extra: Record<string, unknown> = {};
        if (unwatchedBy && unwatchedBy.length > 1) {
            const rest = unwatchedBy.slice(1);
            extra.peersNotChecked = rest;
            extra.peersNotCheckedNote = `Only "${unwatchedBy[0]}" was checked. ${rest.join(', ')} could NOT be checked in the same search: do not claim they have not seen these titles.`;
        }
        if (queryDropped) {
            extra.queryNotApplied = args.query;
            extra.queryNote = `sortBy, addedWithinDays and maxAgeRating work on the whole library and cannot be combined with a text search, so the text "${untrustedInline(args.query, 80)}" was NOT used: these results are filtered and sorted only. Say so if the text mattered, or search again with query and without those three.`;
        }
        if (Object.keys(extra).length === 0) return result;
        const summary = parseSummary(result);
        if (!summary || typeof summary !== 'object') return result;
        return { ...result, summaryForModel: JSON.stringify({ ...summary, ...extra }) };
    }
}

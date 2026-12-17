// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The broad branch of `search_media`: several candidate searches in one call,
 * and movies, series, EPISODES and people searched together.
 *
 * Why it exists: a small model asked for "the episode of Stromberg where Theo
 * ..." or "that film with the lighthouse" does better when it first writes down
 * what it KNOWS (original and German titles, actors, episode-title words) and
 * the server then tries all of it at once, than when it searches one guess per
 * round. Each search runs in parallel, the hits are merged and de-duplicated by
 * their internal id, and every hit says which search found it.
 *
 * Nothing here widens access: titles come from the same candidate searches the
 * single-query branch uses, episodes from `searchEpisodesForAssistant` with the
 * request's library and age boundary.
 *
 * @module server/assistant/assistant-tools/search-media-broad
 */

import type { SearchMediaArgs, SearchMediaKind } from '../../../schemas/assistant-merged-tools.js';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import { searchEpisodesForAssistant } from '../../database/queries/episode-search.queries.js';
import { episodeForModel, toEpisodeRow } from './episode-row.js';
import { compactMediaSummary } from './media-summary.js';
import { nameMatchFields } from './name-match.js';
import { clampLimit } from './merged-helpers.js';
import { resultCounts } from './result-counts.js';
import { untrustedInline } from './untrusted-text.js';
import type { AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export const MAX_QUERIES = 6;
/** Searches one call may start, and how many run at the same time. */
export const MAX_TASKS = 12;
export const MAX_CONCURRENT = 4;

/** Run `jobs` with at most `limit` in flight, settling like Promise.allSettled. */
export async function settleLimited<T>(
    jobs: ReadonlyArray<() => Promise<T>>,
    limit: number,
): Promise<PromiseSettledResult<T>[]> {
    const out: PromiseSettledResult<T>[] = new Array(jobs.length);
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < jobs.length) {
            const index = next++;
            try {
                out[index] = { status: 'fulfilled', value: await jobs[index]() };
            } catch (reason) {
                out[index] = { status: 'rejected', reason };
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
    return out;
}

/** The episode arguments that a call without the episode kind cannot use. */
export function unusedEpisodeArgs(args: SearchMediaArgs): string[] {
    if (!args.kinds || args.kinds.includes('episode')) return [];
    return (['series', 'season', 'episode'] as const).filter((k) => args[k] !== undefined);
}
const DEFAULT_LIMIT = 10;

export interface BroadPlan {
    queries: string[];
    kinds: ReadonlySet<SearchMediaKind>;
    /** Movies and/or series are searched. */
    titles: boolean;
    episodes: boolean;
    people: boolean;
    /** `mediaType` for the title searches: the argument, else implied by `kinds`. */
    mediaType: 'movie' | 'tv' | undefined;
}

/** The distinct, trimmed candidate searches of a call: `query` first, then `queries`. */
export function collectQueries(args: SearchMediaArgs): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of [args.query, ...(args.queries ?? [])]) {
        const text = raw?.trim();
        if (!text) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(text);
    }
    return out.slice(0, MAX_QUERIES);
}

/** `mediaType`, else the one that `kinds` (only movie, or only series) implies. */
export function impliedMediaType(args: SearchMediaArgs): 'movie' | 'tv' | undefined {
    if (args.mediaType) return args.mediaType;
    const kinds = new Set(args.kinds ?? []);
    if (kinds.has('movie') && !kinds.has('series')) return 'movie';
    if (kinds.has('series') && !kinds.has('movie')) return 'tv';
    return undefined;
}

/**
 * Whether this call needs the broad branch, and with what. Null: the call is
 * one plain search and the single-search branch answers it unchanged.
 */
export function planBroadSearch(args: SearchMediaArgs): BroadPlan | null {
    const queries = collectQueries(args);
    const episodeArgs =
        args.series !== undefined || args.season !== undefined || args.episode !== undefined;
    const requested = args.kinds ? new Set(args.kinds) : null;
    const episodes = requested ? requested.has('episode') : episodeArgs;
    const people = requested ? requested.has('person') : false;
    const titles = requested
        ? requested.has('movie') || requested.has('series')
        : !episodeArgs || queries.length > 0;

    const multiple = queries.length > 1;
    if (!multiple && !episodes && !people) return null;

    const mediaType = impliedMediaType(args);
    const kinds = new Set<SearchMediaKind>();
    if (titles) {
        if (mediaType !== 'tv') kinds.add('movie');
        if (mediaType !== 'movie') kinds.add('series');
    }
    if (episodes) kinds.add('episode');
    if (people) kinds.add('person');
    return { queries, kinds, titles, episodes, people, mediaType };
}

interface Found<T> {
    label: string;
    items: T[];
}

interface Merged<T> {
    item: T;
    matched: string[];
}

/**
 * Merge result lists of several searches: by rank across the lists (so every
 * search contributes its best hit first), one entry per key, remembering every
 * search that found it.
 */
export function mergeByRank<T>(lists: Found<T>[], keyOf: (item: T) => string): Merged<T>[] {
    const byKey = new Map<string, Merged<T>>();
    const order: Merged<T>[] = [];
    const longest = Math.max(0, ...lists.map((l) => l.items.length));
    for (let rank = 0; rank < longest; rank++) {
        for (const list of lists) {
            const item = list.items[rank];
            if (item === undefined) continue;
            const key = keyOf(item);
            const hit = byKey.get(key);
            if (hit) {
                if (!hit.matched.includes(list.label)) hit.matched.push(list.label);
            } else {
                const entry = { item, matched: [list.label] };
                byKey.set(key, entry);
                order.push(entry);
            }
        }
    }
    return order;
}

/** Runs the title or person search of ONE candidate; supplied by `search_media`. */
export type RunCandidates = (
    source: 'query' | 'person',
    args: SearchMediaArgs,
    ctx: AssistantToolContext,
) => Promise<AssistantToolExecuteResult>;

interface Task {
    label: string;
    kind: 'titles' | 'episodes';
    run: () => Promise<unknown>;
}

function parseObject(text: string): Record<string, unknown> {
    try {
        const parsed: unknown = JSON.parse(text);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

export async function broadSearch(
    args: SearchMediaArgs,
    plan: BroadPlan,
    ctx: AssistantToolContext,
    runCandidates: RunCandidates,
): Promise<AssistantToolExecuteResult> {
    const limit = clampLimit(ctx, args.limit, DEFAULT_LIMIT);
    const base: SearchMediaArgs = {
        ...args,
        query: undefined,
        queries: undefined,
        person: undefined,
        keywords: undefined,
        mediaType: plan.mediaType,
        limit,
    };

    const tasks: Task[] = [];
    if (plan.titles) {
        for (const query of plan.queries) {
            tasks.push({
                label: query,
                kind: 'titles',
                run: () => runCandidates('query', { ...base, query }, ctx),
            });
        }
    }
    if (args.person && (plan.titles || plan.people)) {
        const person = args.person;
        tasks.push({
            label: `person:${person}`,
            kind: 'titles',
            run: () => runCandidates('person', { ...base, person }, ctx),
        });
    }
    if (plan.people) {
        for (const name of plan.queries) {
            if (name.length < 2) continue;
            tasks.push({
                label: `person:${name}`,
                kind: 'titles',
                run: () => runCandidates('person', { ...base, person: name }, ctx),
            });
        }
    }
    if (plan.episodes) {
        const options = {
            deniedGroupIds: ctx.accessCtx.deniedGroupIds,
            ageRating: ctx.accessCtx.ageRating,
        };
        const hasNumbers =
            args.series !== undefined || args.season !== undefined || args.episode !== undefined;
        const texts: Array<string | undefined> = plan.queries.length > 0 ? plan.queries : [];
        if (texts.length === 0 && hasNumbers) texts.push(undefined);
        for (const text of texts) {
            tasks.push({
                label: text ?? `episodes of ${args.series ?? 'any series'}`,
                kind: 'episodes',
                run: () =>
                    searchEpisodesForAssistant(
                        ctx.sql,
                        {
                            text,
                            series: args.series,
                            seasonNumber: args.season,
                            episodeNumber: args.episode,
                            userId: ctx.userId,
                            limit,
                            looseFallback: plan.queries.length <= 1,
                        },
                        options,
                    ),
            });
        }
    }

    if (tasks.length === 0) {
        return {
            summaryForModel: JSON.stringify({
                ok: false,
                note: 'Nothing to search: give queries, or for episodes a series, season or episode.',
            }),
        };
    }

    const skipped = tasks.splice(MAX_TASKS).map((t) => untrustedInline(t.label, 60));
    const settled = await settleLimited(
        tasks.map((t) => t.run),
        MAX_CONCURRENT,
    );
    const failed: string[] = [];
    const titleLists: Found<AssistantMovieRow>[] = [];
    const episodeLists: Found<AssistantMovieRow>[] = [];
    const notApplied = new Set<string>(unusedEpisodeArgs(args));
    let filterNote: unknown;
    let keywordFallback: Record<string, unknown> | undefined;
    settled.forEach((outcome, index) => {
        const task = tasks[index];
        if (outcome.status === 'rejected') {
            failed.push(untrustedInline(task.label, 60));
            ctx.logger?.warn('search_media: one search failed', {
                kind: task.kind,
                error: outcome.reason instanceof Error ? outcome.reason.name : 'unknown',
            });
            return;
        }
        if (task.kind === 'episodes') {
            const rows = outcome.value as Parameters<typeof toEpisodeRow>[0][];
            episodeLists.push({ label: task.label, items: rows.map(toEpisodeRow) });
            return;
        }
        const result = outcome.value as AssistantToolExecuteResult;
        titleLists.push({ label: task.label, items: result.media ?? [] });
        const summary = parseObject(result.summaryForModel);
        if (Array.isArray(summary.filtersNotApplied)) {
            for (const name of summary.filtersNotApplied) notApplied.add(String(name));
        }
        filterNote ??= summary.filterNote;
        if (summary.searchMode !== undefined) {
            keywordFallback ??= {
                searchMode: summary.searchMode,
                keywordFallbackNote: summary.keywordFallbackNote,
            };
        }
    });
    if (failed.length === tasks.length) {
        // Every search failed: let the dispatch loop report a plain tool failure.
        const first = settled.find((o): o is PromiseRejectedResult => o.status === 'rejected');
        throw first?.reason instanceof Error ? first.reason : new Error('search_media failed');
    }

    const labelled = tasks.length > 1;
    const titleHits = mergeByRank(titleLists, (row) => row.media_id || row.title).slice(0, limit);
    const episodeHits = mergeByRank(episodeLists, (row) => row.episode!.id).slice(0, limit);

    const summary: Record<string, unknown> = {
        searched: {
            queries: plan.queries.map((q) => untrustedInline(q, 120)),
            kinds: [...plan.kinds],
        },
    };
    if (plan.titles || plan.people) {
        summary.titles = {
            ...resultCounts(titleHits.length, limit),
            results: titleHits.map((hit) => ({
                ...compactMediaSummary(hit.item),
                ...(labelled
                    ? { matchedQueries: hit.matched.map((m) => untrustedInline(m, 80)) }
                    : {}),
            })),
        };
    }
    if (plan.episodes) {
        summary.episodes = {
            ...resultCounts(episodeHits.length, limit),
            results: episodeHits.map((hit) =>
                episodeForModel(
                    hit.item,
                    labelled ? hit.matched.map((m) => untrustedInline(m, 80)) : [],
                ),
            ),
        };
    }

    const hitsPerLabel = new Map<string, number>();
    for (const list of [...titleLists, ...episodeLists]) {
        hitsPerLabel.set(list.label, (hitsPerLabel.get(list.label) ?? 0) + list.items.length);
    }
    const empty = [...hitsPerLabel].filter(([, count]) => count === 0).map(([label]) => label);
    if (labelled && empty.length > 0 && empty.length < hitsPerLabel.size) {
        summary.noHitsFor = empty.map((q) => untrustedInline(q, 80));
    }
    if (titleHits.length + episodeHits.length === 0) {
        summary.note =
            'All of these searches came back empty in the accessible library. Only now may you say it is not there, and only for what was searched.';
    }
    if (notApplied.size > 0) {
        summary.filtersNotApplied = [...notApplied];
        summary.notAppliedNote = `${[...notApplied].join(', ')} had NO effect on these results (not combinable with the search, or the kind it belongs to was not searched). Say so, or search again.`;
    }
    if (filterNote !== undefined) summary.filterNote = filterNote;
    if (keywordFallback) Object.assign(summary, keywordFallback);
    // One named title next to episodes or people: was it found by name? With
    // several guesses at once nothing says which one the user meant.
    if (plan.titles && plan.queries.length === 1) {
        Object.assign(
            summary,
            nameMatchFields(
                plan.queries[0],
                [
                    ...titleLists.flatMap((l) => l.items),
                    // An episode carrying the name was found too ("Theo" is a Stromberg episode).
                    ...episodeLists.flatMap((l) =>
                        l.items.flatMap((row) =>
                            row.episode?.title ? [{ title: row.episode.title }] : [],
                        ),
                    ),
                ],
                ctx,
            ),
        );
    }
    if (skipped.length > 0) {
        summary.skippedSearches = skipped;
        summary.skippedNote = `Too many searches in one call: these were NOT run. Search them in a separate call if they matter.`;
    }
    if (failed.length > 0) {
        summary.failedSearches = failed;
        summary.failedNote = 'These searches failed and are NOT covered by this result.';
    }

    const media = [...titleHits.map((h) => h.item), ...episodeHits.map((h) => h.item)];
    return { summaryForModel: JSON.stringify(summary), media };
}

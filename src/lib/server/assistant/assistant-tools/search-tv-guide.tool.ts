// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `search_tv_guide` backend of `tv_guide`: when and where is X on.
 *
 * Several candidate searches in one call ("Bundesliga", "Fußball", "Sportschau"),
 * each matched German and English with every word, then with any word when
 * that finds nothing (`searchGuideProgrammes`). The hits are merged by
 * programme and start, and every hit says which search found it.
 *
 * The result always states how far the guide reaches (the latest programme
 * start on the lineup). The guide data is days short of what a question about
 * "next weekend" asks, so an empty answer without that bound would read as
 * "it is not on".
 *
 * The feed has no repeat flag, so rows are marked `repeat: true` here (see
 * `guide-repeats.ts`) and ranked after the first airings.
 *
 * Programme titles and descriptions come from an XMLTV feed and are untrusted
 * text: every one goes through `untrustedInline` before the model sees it. The
 * guide card block is built here from the rows themselves, so the model writes
 * none of it.
 *
 * Only registered when the caller may view Live TV (`accessCtx.liveTvAllowed`),
 * and defensively re-checks that flag.
 *
 * @module server/assistant/assistant-tools/search-tv-guide.tool
 */

import {
    searchTvGuideArgsSchema,
    ASSISTANT_BACKEND_NAMES,
    type SearchTvGuideArgs,
} from '../../../schemas/assistant-tools.js';
import type { AssistantGuideBlock } from '../../../schemas/assistant-ui.js';
import {
    getEarliestGuideStarts,
    getGuideHorizon,
    guideSearchTerms,
    searchGuideProgrammes,
    type GuideSearchRow,
} from '../../database/queries/livetv-programs.queries.js';
import { channelImageSet } from '../../services/image-descriptor/resources.js';
import { detectRepeats, normalizeGuideTitle, titlesToLookUp } from './guide-repeats.js';
import { mergeByRank, settleLimited, MAX_CONCURRENT, MAX_QUERIES } from './search-media-broad.js';
import { resultCounts } from './result-counts.js';
import { untrustedInline } from './untrusted-text.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

/** Programmes one search returns. */
const PER_QUERY = 10;
/** Programmes the merged answer lists. */
const MAX_RESULTS = 15;
/** Programmes the guide card shows. */
const MAX_CARDS = 6;
const MAX_CHANNELS_LISTED = 4;
const HORIZON_TTL_MS = 60_000;

let horizonCache: { at: number; value: Date | null } | null = null;

/** The guide's last programme start, cached for a minute (it changes with an import, not per request). */
export async function guideHorizon(
    sql: Parameters<typeof getGuideHorizon>[0],
    now: number = Date.now(),
): Promise<Date | null> {
    if (horizonCache && now - horizonCache.at < HORIZON_TTL_MS) return horizonCache.value;
    const value = await getGuideHorizon(sql);
    horizonCache = { at: now, value };
    return value;
}

/** Test seam: forget the cached horizon. */
export function resetGuideHorizonCache(): void {
    horizonCache = null;
}

/** Date and time in the server's own zone, like `whats_on_tv` reads `atTime`: "Saturday 2026-12-19 15:30". */
export function localStamp(date: Date): string {
    const parts = new Intl.DateTimeFormat('en-GB', {
        weekday: 'long',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('weekday')} ${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

function serverTimeZone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

function unique(args: SearchTvGuideArgs): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of [args.query, ...(args.queries ?? [])]) {
        const text = raw?.trim();
        if (!text || seen.has(text.toLowerCase())) continue;
        seen.add(text.toLowerCase());
        out.push(text);
    }
    return out.slice(0, MAX_QUERIES);
}

interface OneSearch {
    rows: GuideSearchRow[];
    /** Every word had to match, or any one word was enough. */
    mode: 'all' | 'any';
}

async function searchOne(ctx: AssistantToolContext, query: string): Promise<OneSearch> {
    const terms = guideSearchTerms(query);
    if (terms.length === 0) return { rows: [], mode: 'all' };
    const all = await searchGuideProgrammes(ctx.sql, { terms, mode: 'all', limit: PER_QUERY });
    if (all.length > 0 || terms.length < 2) return { rows: all, mode: 'all' };
    const any = await searchGuideProgrammes(ctx.sql, { terms, mode: 'any', limit: PER_QUERY });
    return { rows: any, mode: 'any' };
}

function keyOf(row: GuideSearchRow): string {
    return `${row.title}\u0000${row.start_time.toISOString()}`;
}

/**
 * The earliest known start of each match-shaped title, from the whole guide.
 * One extra query over a handful of titles; a failure only means no lookup.
 */
async function earliestStarts(
    ctx: AssistantToolContext,
    rows: readonly GuideSearchRow[],
): Promise<Map<string, Date>> {
    const out = new Map<string, Date>();
    const titles = titlesToLookUp(rows);
    if (titles.length === 0) return out;
    try {
        for (const r of await getEarliestGuideStarts(ctx.sql, titles)) {
            out.set(normalizeGuideTitle(r.title), r.first_start);
        }
    } catch (err) {
        ctx.logger?.warn('tv_guide: repeat lookup failed', {
            error: err instanceof Error ? err.name : 'unknown',
        });
    }
    return out;
}

function guideBlock(
    rows: Array<{ row: GuideSearchRow; repeat: boolean }>,
    now: number,
): AssistantGuideBlock {
    return {
        type: 'guide',
        items: rows.slice(0, MAX_CARDS).map(({ row, repeat }) => ({
            title: untrustedInline(row.title, 200),
            ...(repeat ? { repeat: true } : {}),
            start: row.start_time.toISOString(),
            end: row.end_time.toISOString(),
            live: row.start_time.getTime() <= now && now < row.end_time.getTime(),
            channels: (row.channels ?? []).slice(0, 3).map((c) => ({
                id: c.id,
                name: untrustedInline(c.name, 120),
                ...(c.logo_url
                    ? { logoHref: channelImageSet('internal', c.id, c.logo_url).primary?.href }
                    : {}),
            })),
        })),
    };
}

export const searchTvGuideTool: AssistantTool<SearchTvGuideArgs> = {
    name: ASSISTANT_BACKEND_NAMES.SEARCH_TV_GUIDE,
    description:
        'Search the Live TV guide for a show, sports event, team or topic: when and on which channel. Several searches per call.',
    argsSchema: searchTvGuideArgsSchema,

    async execute(
        args: SearchTvGuideArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        if (!ctx.accessCtx.liveTvAllowed) {
            return {
                summaryForModel: JSON.stringify({
                    available: false,
                    note: 'Live TV is not available to this user.',
                }),
            };
        }

        const queries = unique(args);
        const horizon = await guideHorizon(ctx.sql);
        // A guide whose last programme starts in the past has no data for the
        // coming days at all (an import stopped). Say that, not "reaches until
        // <a past date>", which the model read as a future limit.
        const guideStale = horizon !== null && horizon.getTime() < Date.now();
        const horizonFields = {
            timeZone: serverTimeZone(),
            guideReachesUntil: horizon ? localStamp(horizon) : null,
            ...(horizon === null
                ? { guideNote: 'The TV guide holds no programme data at all.' }
                : guideStale
                  ? {
                        guideNote:
                            'The TV guide has NO current data: its last programme started in the past. Say the guide is out of date; do not say what is or is not on.',
                    }
                  : {}),
        };
        if (queries.length === 0) {
            return {
                summaryForModel: JSON.stringify({
                    available: true,
                    found: false,
                    ...horizonFields,
                    note: 'Nothing to search: give query or queries.',
                }),
            };
        }

        const settled = await settleLimited(
            queries.map((q) => () => searchOne(ctx, q)),
            MAX_CONCURRENT,
        );
        const failed: string[] = [];
        const lists: Array<{ label: string; items: GuideSearchRow[] }> = [];
        const anyWord: string[] = [];
        settled.forEach((outcome, index) => {
            const label = queries[index];
            if (outcome.status === 'rejected') {
                failed.push(untrustedInline(label, 60));
                ctx.logger?.warn('tv_guide: one search failed', {
                    error: outcome.reason instanceof Error ? outcome.reason.name : 'unknown',
                });
                return;
            }
            lists.push({ label, items: outcome.value.rows });
            if (outcome.value.mode === 'any' && outcome.value.rows.length > 0) {
                anyWord.push(untrustedInline(label, 60));
            }
        });
        if (failed.length === queries.length) {
            // Every search failed: let the dispatch loop report a plain tool failure.
            const first = settled.find((o): o is PromiseRejectedResult => o.status === 'rejected');
            throw first?.reason instanceof Error ? first.reason : new Error('tv_guide failed');
        }

        const labelled = queries.length > 1;
        const merged = mergeByRank(lists, keyOf);
        const repeatFlags = detectRepeats(
            merged.map((h) => h.item),
            {
                earliestByTitle: await earliestStarts(
                    ctx,
                    merged.map((h) => h.item),
                ),
            },
        );
        // First airings before repeats; the merge order stays within each group.
        const hits = merged
            .map((h, i) => ({ ...h, repeat: repeatFlags[i] }))
            .sort((a, b) => Number(a.repeat) - Number(b.repeat))
            .slice(0, MAX_RESULTS);
        const now = Date.now();

        ctx.logger?.debug('tv_guide search executed', {
            queries: queries.length,
            results: hits.length,
        });

        const summary: Record<string, unknown> = {
            available: true,
            found: hits.length > 0,
            searched: queries.map((q) => untrustedInline(q, 120)),
            ...horizonFields,
            ...resultCounts(hits.length, MAX_RESULTS),
            programmes: hits.map(({ item: p, matched, repeat }) => ({
                title: untrustedInline(p.title, 160),
                ...(repeat ? { repeat: true } : {}),
                start: localStamp(p.start_time),
                end: localStamp(p.end_time).slice(-5),
                status:
                    p.start_time.getTime() <= now && now < p.end_time.getTime()
                        ? 'live now'
                        : p.start_time.getTime() > now
                          ? 'upcoming'
                          : 'ended',
                channels: (p.channels ?? [])
                    .slice(0, MAX_CHANNELS_LISTED)
                    .map((c) => untrustedInline(c.name, 80)),
                description: p.description ? untrustedInline(p.description, 200) : undefined,
                ...(labelled ? { matchedQueries: matched.map((m) => untrustedInline(m, 80)) } : {}),
            })),
        };
        if (hits.length === 0) {
            summary.note = guideStale
                ? `The guide is out of date: its last programme started ${localStamp(horizon)}, so it has nothing for now or the coming days. Say the TV guide has no current data; do not say whether it is on.`
                : horizon
                  ? `Nothing in the guide matches. The guide only has programmes up to ${localStamp(horizon)}: say so, and that anything later is not in it yet. Do not claim it is not on.`
                  : 'The guide is empty: no programme data is loaded.';
        } else {
            summary.note =
                'A card with channel and time is on screen: do not repeat every row. Give channel, weekday and time of the best match. Programmes after guideReachesUntil are not in the guide. repeat: true = a repeat or replay: never call it the next game or live; if every match is a repeat, say so. Programmes have no ref: write their titles as plain text, never as links.';
        }
        if (anyWord.length > 0) {
            summary.anyWordSearches = anyWord;
            summary.anyWordNote =
                'No programme matched ALL words of these searches, so any single word counted: check each hit really fits.';
        }
        if (failed.length > 0) {
            summary.failedSearches = failed;
            summary.failedNote = 'These searches failed and are NOT covered by this result.';
        }

        return {
            summaryForModel: JSON.stringify(summary),
            ...(hits.length > 0
                ? {
                      ui: [
                          guideBlock(
                              hits.map((h) => ({ row: h.item, repeat: h.repeat })),
                              now,
                          ),
                      ],
                  }
                : {}),
        };
    },
};

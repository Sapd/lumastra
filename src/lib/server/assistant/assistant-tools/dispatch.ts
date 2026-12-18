// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The assistant tool-calling dispatch loop (agentic RAG).
 *
 * Repeatedly calls the chat model (via the provider-neutral {@link ChatProvider}
 * — OpenAI or Anthropic) with the typed `tools` array; whenever the model
 * returns tool calls, each call's arguments are validated against the tool's
 * Zod schema BEFORE execution (the prompt-injection boundary), the tool runs
 * access-scoped, and its result is fed back. The loop ends when the model
 * returns a plain answer, or is force-finalized at the round cap.
 *
 * Security/cost properties:
 * - The raw user message is fenced in `<user_message>` delimiters so the
 *   model treats it as data, not instructions (finding F5).
 * - Token usage is summed across every round so the caller can record true
 *   multi-round cost (findings: cost & rate limiting preserved).
 * - Card-worthy media surfaced by tools is collected and de-duplicated, so
 *   recommended cards come from real tool results — no regex round-trip.
 * - Provider-native assistant turns (incl. Claude thinking blocks) are replayed
 *   verbatim across rounds via the neutral `assistant_tools` message, so a
 *   thinking-enabled backend doesn't reject the follow-up round.
 *
 * @module server/assistant/assistant-tools/dispatch
 */

import { randomUUID } from 'node:crypto';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import type { RecommendedMusic } from '../../../schemas/assistant-types.js';
import type { AssistantTool, AssistantToolContext, AssistantToolLogger } from './types.js';
import { buildNeutralToolDefs } from './to-openai-schema.js';
import { escapeFenceDelimiters, fenceUntrusted } from './untrusted-text.js';
import type { AssistantUiBlock } from '../../../schemas/assistant-ui.js';
import { mediaRef } from './write-result.js';
import {
    episodePosition,
    likeSubject,
    likeTitle,
    mentionedInTextOrder,
} from '../assistant-card-filter.js';
import type {
    ChatProvider,
    ChatRequest,
    ChatResult,
    NeutralMessage,
} from '../assistant-provider/types.js';

/** Cards shown for titles the answer does not link (linked titles are never cut). */
const MAX_CARDS = 6;

/** Upper bound for UI blocks one request may put on screen. */
const MAX_UI_BLOCKS_PER_INVOCATION = 12;

// Implemented in `untrusted-text.ts` (dependency-free, shared with
// `assistant-service.ts`); re-exported because callers and tests import it here.
export { escapeFenceDelimiters };

/** Wrap a tool result so the model treats it as data, mirroring `<user_message>` (P5). */
export function fenceToolResult(name: string, content: string): string {
    return `<tool_result name="${name}">\n${escapeFenceDelimiters(content, 'tool_result')}\n</tool_result>`;
}

/**
 * Progress event emitted by {@link runAssistantToolLoop} when an `onEvent`
 * callback is supplied (SSE streaming path). When `onEvent` is absent the loop
 * runs exactly as before (non-streaming, for the plugin bridge).
 *
 * - `round`   — a model round-trip is starting. The frontend resets its
 *               in-progress text buffer on this, since only the FINAL round's
 *               text is the answer (earlier rounds may stream partial text
 *               before deciding to call a tool).
 * - `text` / `thinking` — forwarded provider deltas as they stream.
 * - `tool_start` / `tool_end` — a tool invocation began / finished.
 */
/** A media ref the client can resolve: `<providerId>:movie|series` or `episode:<uuid>`. */
const REF_SHAPE =
    /^(?:episode:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[\w.-]+:(?:movie|series))$/i;

/**
 * Make the model's title links match what the cards can open.
 *
 * The client turns `[Title](ref:<ref>)` into a link that opens the card with
 * that ref; a ref no tool returned becomes a link that does nothing. Qwen
 * writes those (`[Show](ref:)`, `ref:tv:12107`, guide programmes, invented ids)
 * and also drops the `ref:` prefix (`[Show](108978:series)`). Known refs keep
 * or regain their link; every other ref link becomes its plain title. So does
 * any other target that is not one the client renders (`jellyfin:…`, `tmdb:…`,
 * a bare id): the link text stays, the target goes.
 * Exported for unit testing.
 */
export function repairRefLinks(text: string, surfaced: ReadonlyMap<string, unknown>): string {
    return text.replace(
        /\[([^\]\n]+)\]\(([^)\n]*)\)/g,
        (match, title: string, raw: string, offset: number) => {
            const target = raw.trim();
            const hasPrefix = /^ref(?::|$)/i.test(target);
            // An ordinary link the client renders stays as written.
            if (!hasPrefix && isRenderedLinkTarget(target)) return match;
            // A target with spaces is only ours when it says ref: ("ref:Solo
            // Leveling", Qwen 2026-12-17); anything else is plain text.
            if (/\s/.test(target) && !hasPrefix) return title;
            const ref = hasPrefix ? target.replace(/^ref:?/i, '') : target;
            const known = surfaced.has(ref) ? ref : refFromOddForm(ref, surfaced);
            if (known !== null) {
                const row = surfaced.get(known);
                const fits = known.startsWith('episode:')
                    ? episodeLinkFits(title, row)
                    : linkTitleFits(title, row);
                if (fits && known.startsWith('episode:')) {
                    const named = namedEpisodeAfterLink(title, text.slice(offset + match.length));
                    if (named && !namesEpisode(named, row)) {
                        const fixed = episodeRefByName(named, row, surfaced);
                        if (fixed !== null) return `[${title}](ref:${fixed})`;
                        const series = refByTitle(
                            String((row as EpisodeRowShape).title ?? ''),
                            surfaced,
                        );
                        return series !== null ? `[${title}](ref:${series})` : title;
                    }
                }
                if (fits) return `[${title}](ref:${known})`;
                // The id belongs to another title (the model reused one): the
                // link text decides which result it meant.
                const other = known.startsWith('episode:')
                    ? (episodeRefByLink(title, surfaced) ?? refByTitle(title, surfaced))
                    : refByTitle(title, surfaced);
                return other !== null ? `[${title}](ref:${other})` : title;
            }
            if (hasPrefix || REF_SHAPE.test(ref) || ODD_REF_SHAPE.test(ref)) {
                const other = refByTitle(title, surfaced);
                return other !== null ? `[${title}](ref:${other})` : title;
            }
            // Any other target (jellyfin:, tmdb:, imdb:, a bare id, mailto:) is not a link the
            // client can open: the link text stays, the target goes.
            return title;
        },
    );
}

interface NamedAfterLink {
    season?: number;
    episode?: number;
    title?: string;
}

/**
 * The episode a link names beyond its series: a code (`S04E10`, `4x10`) or a
 * quoted title, inside the link text or directly after the link. Null when it
 * names none.
 */
function namedEpisodeAfterLink(linkText: string, after: string): NamedAfterLink | null {
    const code = /(?<![\p{L}\p{N}])(?:s(\d{1,3})\s*e(\d{1,3})|(\d{1,2})x(\d{1,3}))(?![\p{N}])/iu;
    const quoted = /["„“«‚‘]([^"”“»’\n]{1,80})["”“»’]/u;
    const out: NamedAfterLink = {};
    const inLink = code.exec(linkText);
    const tail = /^[\s,:;–—-]*(?:\(|\[)?\s*/u.exec(after)?.[0].length ?? 0;
    const rest = after.slice(tail);
    const lead = code.exec(rest);
    const m = inLink ?? (lead && lead.index === 0 ? lead : null);
    if (m) {
        out.season = Number(m[1] ?? m[3]);
        out.episode = Number(m[2] ?? m[4]);
    }
    const afterCode = m && m === lead ? rest.slice(m[0].length).replace(/^[\s,:;–—-]+/u, '') : rest;
    const q = quoted.exec(inLink ? rest : afterCode);
    const qi = quoted.exec(linkText);
    const chosen = qi ?? (q && q.index === 0 ? q : null);
    if (chosen) out.title = chosen[1].trim();
    return out.season === undefined && out.title === undefined ? null : out;
}

/** True when the code or title the text names is this episode's. */
function namesEpisode(named: NamedAfterLink, row: unknown): boolean {
    const ep = (row as EpisodeRowShape | null | undefined)?.episode;
    if (!ep) return true;
    if (named.season !== undefined) {
        return ep.seasonNumber === named.season && ep.episodeNumber === named.episode;
    }
    return typeof ep.title !== 'string' || !named.title || sameName(named.title, ep.title);
}

/** The one surfaced episode of the same series that the named code or title fits, or null. */
function episodeRefByName(
    named: NamedAfterLink,
    row: unknown,
    surfaced: ReadonlyMap<string, unknown>,
): string | null {
    const series = String((row as EpisodeRowShape).title ?? '');
    const hits = [...surfaced.entries()].filter(([ref, other]) => {
        if (!ref.startsWith('episode:')) return false;
        const o = other as EpisodeRowShape;
        return (
            typeof o.title === 'string' && sameName(o.title, series) && namesEpisode(named, other)
        );
    });
    return hits.length === 1 ? hits[0][0] : null;
}

/**
 * A target the client turns into a link: http(s) (`safeExternalHref`) or a
 * same-origin path (`/watch/…`, never `//host`). Anything else is not a link.
 */
function isRenderedLinkTarget(target: string): boolean {
    return /^https?:\/\//i.test(target) || /^\/(?![/\\])/.test(target);
}

/** `tv:2737:series`, `movie:55:movie`, `tv:12107`: a provider id with the type in front. */
const ODD_REF_SHAPE = /^(?:tv|series|movie|film)[:_-]\d+(?::(?:tv|series|movie|film))?$/i;

/** The surfaced ref an odd-looking ref names (`tv:2737:series` -> `2737:series`), or null. */
function refFromOddForm(ref: string, surfaced: ReadonlyMap<string, unknown>): string | null {
    const m = /^(tv|series|movie|film)[:_-](\d+)(?::(tv|series|movie|film))?$/i.exec(ref);
    if (!m) return null;
    for (const kind of [m[1], m[3]]) {
        if (!kind) continue;
        const type = /^(?:tv|series)$/i.test(kind) ? 'series' : 'movie';
        const candidate = `${m[2]}:${type}`;
        if (surfaced.has(candidate)) return candidate;
    }
    return null;
}

const normalizeTitle = (value: string): string =>
    value
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

/** Whole-word containment either way ("Frieren" fits "Frieren: Beyond Journey's End"). */
function sameName(a: string, b: string): boolean {
    const x = normalizeTitle(a);
    const y = normalizeTitle(b);
    if (!x || !y) return false;
    if (x === y) return true;
    const [short, long] = x.length <= y.length ? [x, y] : [y, x];
    return short.length >= 4 && ` ${long} `.includes(` ${short} `);
}

/** True when the link text names the row (or the row has no title to check against). */
function linkTitleFits(linkText: string, row: unknown): boolean {
    const r = row as
        { title?: unknown; original_title?: unknown; english_title?: unknown } | null | undefined;
    const names = [r?.title, r?.original_title, r?.english_title].filter(
        (n): n is string => typeof n === 'string' && n !== '',
    );
    return names.length === 0 || names.some((n) => sameName(linkText, n));
}

type EpisodeRowShape = {
    title?: unknown;
    episode?: { seasonNumber?: unknown; episodeNumber?: unknown; title?: unknown };
};

/** True when the link text names the episode: its series, its own title or its code. */
function episodeLinkFits(linkText: string, row: unknown): boolean {
    const r = row as EpisodeRowShape | null | undefined;
    if (typeof r?.title !== 'string' || !r.episode) return true;
    if (sameName(linkText, r.title)) return true;
    const { seasonNumber, episodeNumber, title } = r.episode;
    if (typeof title === 'string' && title && sameName(linkText, title)) return true;
    return (
        typeof seasonNumber === 'number' &&
        typeof episodeNumber === 'number' &&
        episodePosition(linkText, { season: seasonNumber, episode: episodeNumber }) >= 0
    );
}

/** The one surfaced episode ref the link text names by its title or code, or null. */
function episodeRefByLink(linkText: string, surfaced: ReadonlyMap<string, unknown>): string | null {
    const hits = [...surfaced.entries()].filter(
        ([ref, row]) =>
            ref.startsWith('episode:') &&
            episodeLinkFits(linkText, row) &&
            !sameName(linkText, String((row as EpisodeRowShape).title ?? '')),
    );
    return hits.length === 1 ? hits[0][0] : null;
}

/** The one surfaced ref whose title the link text names (episode refs excluded), or null. */
function refByTitle(linkText: string, surfaced: ReadonlyMap<string, unknown>): string | null {
    const hits = [...surfaced.entries()].filter(
        ([ref, row]) =>
            !ref.startsWith('episode:') && linkTitleFits(linkText, row) && hasTitle(row),
    );
    return hits.length === 1 ? hits[0][0] : null;
}

const hasTitle = (row: unknown): boolean =>
    typeof (row as { title?: unknown } | null | undefined)?.title === 'string';

export type AssistantLoopEvent =
    | { readonly type: 'round'; readonly round: number }
    | { readonly type: 'text'; readonly delta: string }
    | { readonly type: 'thinking'; readonly delta: string }
    | { readonly type: 'tool_start'; readonly name: string; readonly round: number }
    | { readonly type: 'ui'; readonly block: AssistantUiBlock }
    | {
          readonly type: 'tool_end';
          readonly name: string;
          readonly ok: boolean;
          readonly ms: number;
      };

export interface AssistantToolLoopOptions {
    readonly provider: ChatProvider;
    readonly systemPrompt: string;
    readonly userMessage: string;
    /**
     * The history turns were NOT all written by the asker (a shared room's
     * recent messages). Fence them as `<untrusted_history>` — data to read, never
     * a user's request — instead of `<user_message>`. The live `userMessage` is
     * always the asker's own and keeps its fence.
     */
    readonly untrustedHistory?: boolean;
    /**
     * Text that belongs to THIS request only: today's date, the user's taste
     * snippet, a caller's hint. Placed in a `<context>` fence at the start of
     * the current user turn. It is not stored and not replayed as history.
     */
    readonly contextBlock?: string;
    /**
     * Treat the whole turn as if a tool result had already entered it: every
     * write-class tool gets `confirmRequired` from round 1. Set for turns the
     * user did not type themselves (a suggestion chip, whose text may have
     * been written by a model).
     */
    readonly forceConfirm?: boolean;
    /** Recent prior turns (most recent last) for multi-turn context. */
    readonly history?: ReadonlyArray<{
        role: 'user' | 'assistant';
        content: string;
    }>;
    readonly tools: readonly AssistantTool[];
    readonly ctx: AssistantToolContext;
    /** Per-call completion-token ceiling (default 4000). */
    readonly maxCompletionTokens?: number;
    /** Max tool-calling rounds before forcing a textual answer (default 3). */
    readonly maxRounds?: number;
    /** Skip thinking for this turn (e.g. trivial inputs) to save output tokens. */
    readonly suppressThinking?: boolean;
    /**
     * The last allowed round runs with `tool_choice: 'none'` and thinking off,
     * so after tools returned it must write the answer instead of asking for
     * more tools and leaving the answer to an extra forced round. Only has an
     * effect when `maxRounds > 1`. Off by default (plugin bridge, tests).
     */
    readonly answerOnLastRound?: boolean;
    /**
     * Every round runs with `tool_choice: 'none'` (greetings, thanks, "what can
     * you do"). The tool schemas stay in the request so the cached prefix is
     * the same as for any other question.
     */
    readonly answerWithoutTools?: boolean;
    /**
     * Tool calls to run BEFORE round 1, through the same validation, caps and
     * execution path as a model-issued call. Their (fenced) results go in front
     * of the question, so one model round can answer. Used for questions whose
     * tool is certain ("where was I in X"). Result order is call order.
     */
    readonly prefetch?: ReadonlyArray<{ readonly name: string; readonly args: unknown }>;
    /**
     * A line after each round's tool results, outside their fence: the last
     * thing the model reads before it writes. The answer-language reminder
     * ("Answer in German."), because English tool results made Qwen switch
     * language mid-sentence (preprod 2026-12-17).
     */
    readonly afterToolResults?: string;
    readonly logger?: AssistantToolLogger;
    /**
     * Optional abort signal. Forwarded to every model round-trip so an aborted
     * caller (plugin `ctx.ai.ask` or HTTP disconnect) cancels the in-flight LLM
     * request instead of running to completion and billing tokens for a
     * discarded result.
     */
    readonly signal?: AbortSignal;
    /**
     * Optional progress sink. When provided, the loop STREAMS each model
     * round-trip (via {@link ChatProvider.createChatStream}) and emits
     * {@link AssistantLoopEvent}s (round boundaries, text/thinking deltas, tool
     * start/end). When absent, the loop uses the non-streaming `createChat` and
     * emits nothing (unchanged behaviour for the plugin bridge).
     */
    readonly onEvent?: (event: AssistantLoopEvent) => void;
}

/**
 * Where the tokens of one question went. Estimates (characters / 4): the
 * point is the proportion between the parts, and which of them is paid again
 * with every round, not the provider's exact count.
 */
export interface AssistantTokenBreakdown {
    /** Model round-trips. The system prompt and tool schemas are sent in each. */
    readonly rounds: number;
    /** One copy of the system prompt (includes the user's taste snippet). */
    readonly systemPrompt: number;
    /** One copy of all tool schemas. */
    readonly toolSchemas: number;
    /** Earlier turns sent with this question. */
    readonly history: number;
    /** The question itself, with the per-request context block in front of it. */
    readonly userMessage: number;
    /** All tool results of this question, once. */
    readonly toolResults: number;
    /** Everything the model wrote: answers and tool-call arguments. */
    readonly output: number;
    /** Sum of what was sent over all rounds. */
    readonly estimatedInput: number;
    /**
     * Prompt tokens the provider read from its prefix cache, summed over the
     * rounds. A real count from the provider, not an estimate; absent when the
     * provider reports no cache figures. On a warm cache this approaches
     * `rounds × (systemPrompt + toolSchemas)`.
     */
    readonly cachedPromptTokens?: number;
    /** Prompt tokens the provider wrote to its prefix cache (same source). */
    readonly cacheCreationTokens?: number;
}

const estimateTokens = (chars: number): number => Math.round(chars / 4);

export interface AssistantToolLoopUsage {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
}

export interface AssistantToolLoopResult {
    /** Final assistant answer text. */
    readonly finalText: string;
    /** Summarized model reasoning across rounds, when the backend produced it. */
    readonly thinking?: string;
    /** De-duplicated card-worthy media surfaced across all tool calls. */
    readonly mediaForCards: AssistantMovieRow[];
    /** De-duplicated music cards surfaced across all tool calls. */
    readonly musicForCards: RecommendedMusic[];
    /** UI blocks the tools produced (cards, pending actions, …), in call order. */
    readonly uiBlocks: AssistantUiBlock[];
    /** Where this request's input went, estimated without a tokenizer. */
    readonly breakdown: AssistantTokenBreakdown;
    /** Summed token usage across every round. */
    readonly usage: AssistantToolLoopUsage;
    /** Number of model round-trips performed. */
    readonly rounds: number;
    /** Total number of tool invocations executed. */
    readonly toolCallCount: number;
    /** Names of every tool actually executed, in execution order (for logging). */
    readonly toolNames: string[];
    /** Where the wall-clock time went (model rounds, tools). */
    readonly timing: AssistantLoopTiming;
}

/** One tool call's wall-clock time. */
export interface AssistantToolTiming {
    readonly name: string;
    readonly ms: number;
    readonly ok: boolean;
}

/** One model round-trip and the tools that ran after it. */
export interface AssistantRoundTiming {
    readonly round: number;
    /** Request start to resolved result. */
    readonly modelMs: number;
    /** Request start to the first streamed text/thinking token (streaming only). */
    readonly firstTokenMs?: number;
    /** The tool calls that ran after this round, in the order they finished. */
    readonly tools: readonly AssistantToolTiming[];
    /** Wall-clock of those calls together (they run concurrently). */
    readonly toolsMs: number;
}

export interface AssistantLoopTiming {
    readonly totalMs: number;
    readonly rounds: readonly AssistantRoundTiming[];
    /** Tool calls run before round 1 (see `prefetch`). */
    readonly prefetch: readonly AssistantToolTiming[];
    readonly prefetchMs: number;
}

/**
 * Thrown when the caller's AbortSignal fires mid-loop, or a provider call fails
 * after at least one round completed. Carries the token usage of the rounds
 * that COMPLETED so the caller can still record it against the daily budget —
 * completed rounds were billed by the provider, so treating the run as free
 * would make abort-and-retry (or a late failure) a budget bypass. The original
 * provider error is preserved as `cause`.
 */
export class AssistantLoopAbortedError extends Error {
    readonly usage: AssistantToolLoopUsage;
    readonly rounds: number;
    constructor(cause: unknown, usage: AssistantToolLoopUsage, rounds: number) {
        super('Assistant tool loop aborted', { cause });
        this.name = 'AssistantLoopAbortedError';
        this.usage = usage;
        this.rounds = rounds;
    }
}

/**
 * Tool-call budget. A model may emit any number of calls in one round and a
 * round runs them in parallel: unbounded, one prompt fans out into dozens of
 * embedding calls + vector queries per round, or a bulk write storm. Calls over
 * the budget are answered with an error the model can read, not executed.
 */
const MAX_TOOL_CALLS_PER_ROUND = 8;
const MAX_TOOL_CALLS_PER_INVOCATION = 16;
/** Own-data writes (watchlist, rating, watched, request) per invocation. */
const MAX_WRITE_CALLS_PER_INVOCATION = 3;

/**
 * Tool calls that failed IN A ROW (unknown tool, bad arguments, a tool that
 * threw) before the loop stops offering tools. A round with one successful
 * call resets the count. A weaker model retries the same failing call
 * until the token budget is gone and then has no answer (25-43k tokens for
 * "Sorry, I could not generate a response"). After this many the loop goes
 * straight to the final answer with what it has.
 */
const MAX_FAILED_TOOL_CALLS = 2;
const FAILED_CAP_NOTE =
    ' Tools keep failing: do not call any more. Answer now with what you already have and say briefly what you could not look up.';

const DEFAULT_MAX_COMPLETION_TOKENS = 4000;
// Each round re-sends the growing context; 3 covers the vast majority of
// queries (1 lookup + 1 follow-up + a final answer) while capping the
// cumulative-token blowup of long tool chains.
const DEFAULT_MAX_ROUNDS = 3;

/** Composite-key de-dup so the same title can't card twice. */
function mediaKey(row: AssistantMovieRow): string {
    // Episode pseudo-rows share their series' ids: key them by the episode.
    if (row.episode) return `episode:${row.episode.id}`;
    if (row.primary_ext_id) return `${row.primary_ext_id}:${row.media_type}`;
    return String(row.media_id ?? `${row.title}:${row.media_type}`);
}

/** De-dup music by its UUID + type. */
function musicKey(row: RecommendedMusic): string {
    return `${row.id}:${row.mediaType}`;
}

/**
 * Run the tool-calling loop and return the final answer plus the media to
 * render as cards. Never throws for individual tool failures — a failing tool
 * reports its error back to the model and the loop continues.
 */
export async function runAssistantToolLoop(
    options: AssistantToolLoopOptions,
): Promise<AssistantToolLoopResult> {
    const {
        provider,
        systemPrompt,
        userMessage,
        history,
        untrustedHistory = false,
        contextBlock,
        forceConfirm = false,
        tools,
        ctx,
        maxCompletionTokens = DEFAULT_MAX_COMPLETION_TOKENS,
        maxRounds = DEFAULT_MAX_ROUNDS,
        suppressThinking,
        answerOnLastRound = false,
        answerWithoutTools = false,
        prefetch,
        afterToolResults,
        logger,
        signal,
        onEvent,
    } = options;
    const loopStartedAt = Date.now();
    const roundTimings: AssistantRoundTiming[] = [];
    const prefetchTimings: AssistantToolTiming[] = [];
    let prefetchMs = 0;
    /** Time to first streamed token of the model call in flight. */
    let firstTokenMs: number | undefined;
    /** Tool timings of the call batch in flight. */
    let batchTimings: AssistantToolTiming[] = [];
    const chatOpts = signal ? { signal } : undefined;

    // One id per call to runAssistantToolLoop (one HTTP request / user turn),
    // threaded onto every tool's ctx for this invocation.
    const invocationId = randomUUID();
    // Rows tools returned so far in this request, by ref. One live map shared
    // by every call: a tool in round N sees what rounds 1..N-1 surfaced.
    const surfacedByRef = new Map<string, AssistantMovieRow>();
    const uiBlocks: AssistantUiBlock[] = [];
    const toolCtx: AssistantToolContext = { ...ctx, invocationId, surfaced: surfacedByRef };

    // One model round-trip. When a progress sink is attached we stream (so text
    // and thinking deltas surface live) — the resolved ChatResult is identical
    // in shape to the non-streaming path. Otherwise we run the plain call.
    const runModel = async (req: ChatRequest): Promise<ChatResult> => {
        const startedAt = Date.now();
        firstTokenMs = undefined;
        try {
            let res: ChatResult;
            if (onEvent) {
                res = await provider.createChatStream(req, {
                    ...(signal ? { signal } : {}),
                    onDelta: (delta) => {
                        firstTokenMs ??= Date.now() - startedAt;
                        onEvent(delta);
                    },
                });
            } else {
                res = await provider.createChat(req, chatOpts);
            }
            const modelMs = Date.now() - startedAt;
            roundTimings.push({
                round: rounds,
                modelMs,
                ...(firstTokenMs !== undefined ? { firstTokenMs } : {}),
                tools: [],
                toolsMs: 0,
            });
            logger?.debug('Assistant model round', {
                round: rounds,
                modelMs,
                firstTokenMs,
                toolCalls: res.toolCalls.length,
                outputTokens: res.usage.outputTokens,
            });
            return res;
        } catch (err) {
            // Abort mid-round: hand the caller the usage of the rounds that DID
            // complete (billed by the provider) so it can record them against
            // the daily budget. The aborted round itself never returned usage.
            // A provider failure in a later round (5xx/429/overloaded) leaves the
            // earlier, completed rounds billed too: hand their usage to the
            // caller the same way. A first-round failure carries no usage and
            // stays the raw provider error.
            if (signal?.aborted || inputTokens + outputTokens > 0) {
                throw new AssistantLoopAbortedError(
                    err,
                    { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
                    rounds,
                );
            }
            throw err;
        }
    };

    const toolDefs = buildNeutralToolDefs(tools);
    const toolsByName = new Map<string, AssistantTool>(tools.map((t) => [t.name, t]));

    const messages: NeutralMessage[] = [
        // Prior conversation turns for follow-ups ("yes", "the first one", …).
        // Prior USER turns are fenced in <user_message> exactly like the live
        // message so an injection planted earlier in the history can't act as
        // instructions on a later turn; assistant turns stay raw.
        ...(history ?? []).map((turn): NeutralMessage =>
            turn.role === 'user'
                ? {
                      role: 'user',
                      content: fenceUntrusted(
                          untrustedHistory ? 'untrusted_history' : 'user_message',
                          turn.content,
                      ),
                  }
                : { role: 'assistant', content: turn.content },
        ),
        {
            role: 'user',
            // Fence the raw user input so the model treats it as data, not
            // instructions (prompt-injection defense, finding F5). Escaped
            // so a message containing the literal string `</user_message>`
            // can't break out of the fence (final fix wave, 2026-09-13).
            //
            // Per-request context goes HERE, in front of the question, and
            // never into the system prompt: the system prompt and the tool
            // schemas are the prefix a provider caches, and one changed byte
            // there (a date, a user's ratings) loses the cache for everyone.
            // The context holds library titles, so both fences are escaped
            // in it: a title can neither close <context> nor open a second
            // <user_message>.
            content: `${contextBlock ? `${fenceUntrusted('context', escapeFenceDelimiters(contextBlock, 'user_message'))}\n` : ''}<user_message>\n${escapeFenceDelimiters(userMessage, 'user_message')}\n</user_message>`,
        },
    ];

    // Size accounting for the per-request breakdown (characters).
    const systemChars = systemPrompt.length;
    const toolSchemaChars = JSON.stringify(toolDefs).length;
    const contentChars = (list: readonly NeutralMessage[]): number =>
        list.reduce((sum, m) => sum + ('content' in m && m.content ? m.content.length : 0), 0);
    const historyChars = contentChars(messages.slice(0, -1));
    const userMessageChars = contentChars(messages.slice(-1));
    let toolResultChars = 0;
    let outputChars = 0;
    let cachedPromptTokens: number | undefined;
    let cacheCreationTokens: number | undefined;
    let inputCharsAllRounds = 0;
    const noteModelCall = (result: ChatResult): void => {
        if (result.usage.cachedInputTokens !== undefined) {
            cachedPromptTokens = (cachedPromptTokens ?? 0) + result.usage.cachedInputTokens;
        }
        if (result.usage.cacheCreationTokens !== undefined) {
            cacheCreationTokens = (cacheCreationTokens ?? 0) + result.usage.cacheCreationTokens;
        }
        outputChars +=
            result.text.length +
            result.toolCalls.reduce((sum, c) => sum + c.name.length + c.argumentsJson.length, 0);
    };

    const mediaByKey = new Map<string, AssistantMovieRow>();
    const musicByKey = new Map<string, RecommendedMusic>();
    const thinkingParts: string[] = [];
    const executedToolNames: string[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    let toolCallCount = 0;
    let rounds = 0;
    let usageMissingWarned = false;
    let admittedCalls = 0;
    let admittedWrites = 0;
    let failedCalls = 0;

    // Some OpenAI-compatible/local backends omit `usage`. Without it the daily
    // token budget silently undercounts (and can be bypassed). Warn once so the
    // gap is observable rather than invisible.
    const warnIfNoUsage = (missing: boolean): void => {
        if (missing && !usageMissingWarned) {
            usageMissingWarned = true;
            logger?.warn(
                'Chat completion returned no usage data; assistant token budget will undercount for this backend',
            );
        }
    };

    /**
     * Cards ordered by what the answer actually recommends: titles the model
     * cited via `(ref:...)` links come FIRST, in mention order (the ref format
     * is {@link mediaRef}, not the raw {@link mediaKey}: a series is `:series`); the remaining
     * card-worthy rows follow newest-tool-result-first. Without this, a
     * follow-up turn whose tools re-return earlier items buries the fresh
     * suggestions at the end of the rail.
     */
    // The ref the model links is in the PUBLIC type vocabulary ("series", not "tv").
    const refKey = (row: AssistantMovieRow): string => mediaRef(row) ?? mediaKey(row);
    const orderCardsByMention = (finalText: string): AssistantMovieRow[] => {
        // Named by a ref link or written out as a title (**Title**), in text order.
        const mentioned = mentionedInTextOrder(
            finalText,
            [...mediaByKey.values()],
            (row) => ({
                refs: [refKey(row)],
                title: row.title,
                unseen: !row.watched && !row.in_progress,
                ...(row.episode
                    ? {
                          episode: {
                              series: row.title,
                              season: row.episode.seasonNumber,
                              episode: row.episode.episodeNumber,
                              title: row.episode.title,
                          },
                      }
                    : {}),
            }),
            likeSubject(userMessage),
        );
        const taken = new Set(mentioned);
        const rest = [...mediaByKey.values()].filter((row) => !taken.has(row));
        rest.reverse();
        // Cards the answer names are always kept. Of the others, only the first
        // few: ten cards under three sentences is a wall, and the model can
        // link what it wants shown.
        return [...mentioned, ...rest.slice(0, Math.max(0, MAX_CARDS - mentioned.length))];
    };

    const finalize = (rawText: string): AssistantToolLoopResult => {
        const finalText = repairRefLinks(rawText, surfacedByRef);
        return {
            finalText,
            thinking: thinkingParts.length > 0 ? thinkingParts.join('\n\n') : undefined,
            mediaForCards: orderCardsByMention(finalText),
            musicForCards: [...musicByKey.values()],
            uiBlocks,
            breakdown: {
                rounds,
                systemPrompt: estimateTokens(systemChars),
                toolSchemas: estimateTokens(toolSchemaChars),
                history: estimateTokens(historyChars),
                userMessage: estimateTokens(userMessageChars),
                toolResults: estimateTokens(toolResultChars),
                output: estimateTokens(outputChars),
                estimatedInput: estimateTokens(inputCharsAllRounds),
                ...(cachedPromptTokens !== undefined ? { cachedPromptTokens } : {}),
                ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
            },
            usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
            rounds,
            toolCallCount,
            toolNames: executedToolNames,
            timing: {
                totalMs: Date.now() - loopStartedAt,
                rounds: roundTimings,
                prefetch: prefetchTimings,
                prefetchMs,
            },
        };
    };

    /**
     * Resolve ONE tool call: validate args (the prompt-injection boundary),
     * execute, and return a self-contained outcome. Pure per-call so the round's
     * calls can run in parallel; the caller appends results in the ORIGINAL
     * order for determinism.
     */
    interface ToolOutcome {
        readonly toolCallId: string;
        readonly name: string;
        /** Message content to feed back to the model. */
        readonly content: string;
        readonly media?: readonly AssistantMovieRow[];
        readonly music?: readonly RecommendedMusic[];
        readonly ui?: readonly AssistantUiBlock[];
        /** Whether tool.execute actually ran (validation/JSON failures don't). */
        readonly executed: boolean;
        /** The call failed: unknown tool, bad arguments, or the tool threw. Refusals by a cap are not failures. */
        readonly failed?: boolean;
    }

    const resolveToolCall = async (toolCall: {
        id: string;
        name: string;
        argumentsJson: string;
    }): Promise<ToolOutcome> => {
        const { name, argumentsJson } = toolCall;
        const tool = toolsByName.get(name);
        if (!tool) {
            return {
                toolCallId: toolCall.id,
                name,
                content: `Error: unknown tool "${name}".`,
                executed: false,
                failed: true,
            };
        }

        // P5 (3): a write-class tool may only act on its own in round 1.
        // Round 1 is the only round guaranteed to run before any tool-sourced
        // text exists in the conversation (a hostile guide listing, an
        // overview, an earlier round's tool result: any of them can carry an
        // injected instruction). From round 2 on the call still runs, but with
        // `confirmRequired`, which obliges the tool to PROPOSE a pending action
        // the user confirms with a click instead of changing anything.
        // (Before 2026-12-16 the call was refused outright and the user had to
        // repeat the request in a new message.)
        const callCtx: AssistantToolContext = {
            ...toolCtx,
            confirmRequired: forceConfirm || rounds > 1,
        };

        let parsedArgs: unknown;
        try {
            parsedArgs = argumentsJson ? JSON.parse(argumentsJson) : {};
        } catch {
            // best-effort: malformed LLM-produced tool args are reported back to the model, not swallowed.
            return {
                toolCallId: toolCall.id,
                name,
                content: `Error: arguments for "${name}" were not valid JSON.`,
                executed: false,
                failed: true,
            };
        }

        const validation = tool.argsSchema.safeParse(parsedArgs);
        if (!validation.success) {
            // Zod messages are safe to surface — they help the model self-correct.
            return {
                toolCallId: toolCall.id,
                name,
                content: `Error: invalid arguments for "${name}": ${validation.error.message}`,
                executed: false,
                failed: true,
            };
        }

        onEvent?.({ type: 'tool_start', name, round: rounds });
        const startedAt = Date.now();
        try {
            const toolResult = await tool.execute(validation.data, callCtx);
            const ms = Date.now() - startedAt;
            batchTimings.push({ name, ms, ok: true });
            onEvent?.({ type: 'tool_end', name, ok: true, ms });
            logger?.info('Assistant tool call', {
                tool: name,
                args: JSON.stringify(validation.data).slice(0, 300),
                ms,
                resultChars: toolResult.summaryForModel.length,
                media: (toolResult.media ?? []).length,
                music: (toolResult.music ?? []).length,
            });
            // A "like X" question answered by a plain search: point the model at
            // similar_to once, in the result it is reading (the system hint alone
            // is not followed every time).
            const likeNote =
                name === 'search_media' &&
                toolsByName.has('similar_to') &&
                !executedToolNames.includes('similar_to') &&
                likeTitle(userMessage)
                    ? `\n\nNOTE: the user asks for titles like "${likeTitle(userMessage)}". This search is not a similarity search: call similar_to with that title now and answer from its result.`
                    : '';
            return {
                toolCallId: toolCall.id,
                name,
                content: toolResult.summaryForModel + likeNote,
                media: toolResult.media,
                music: toolResult.music,
                ui: toolResult.ui,
                executed: true,
            };
        } catch (err) {
            const ms = Date.now() - startedAt;
            const msg = err instanceof Error ? err.message : String(err);
            // Full detail to the log; a GENERIC message to the model — err.message
            // can carry SQL / internal details that must not reach the LLM.
            logger?.warn('Assistant tool execution failed', { tool: name, error: msg, ms });
            batchTimings.push({ name, ms, ok: false });
            onEvent?.({ type: 'tool_end', name, ok: false, ms });
            return {
                toolCallId: toolCall.id,
                name,
                content: `Error: tool "${name}" failed.`,
                executed: true,
                failed: true,
            };
        }
    };

    /**
     * Run a batch of model-issued (or prefetched) calls concurrently, in the
     * ORIGINAL order of the result array. The per-round, per-invocation and
     * write caps are applied here, in call order, before anything starts.
     */
    const runToolBatch = async (
        calls: ReadonlyArray<{ id: string; name: string; argumentsJson: string }>,
    ): Promise<{ outcomes: ToolOutcome[]; timings: AssistantToolTiming[]; ms: number }> => {
        batchTimings = [];
        const startedAt = Date.now();
        const outcomes = await Promise.all(
            calls.map((tc, index) => {
                const overRound = index >= MAX_TOOL_CALLS_PER_ROUND;
                const overInvocation = admittedCalls >= MAX_TOOL_CALLS_PER_INVOCATION;
                const isWrite = toolsByName.get(tc.name)?.writeClass !== undefined;
                const overWrites = isWrite && admittedWrites >= MAX_WRITE_CALLS_PER_INVOCATION;
                if (overRound || overInvocation || overWrites) {
                    return Promise.resolve<ToolOutcome>({
                        toolCallId: tc.id,
                        name: tc.name,
                        content: overWrites
                            ? `Error: "${tc.name}" was not run: too many changes to the user's data in one message. Tell the user what was done and ask them to continue in a new message.`
                            : `Error: "${tc.name}" was not run: too many tool calls in this request. Answer with what you already have.`,
                        executed: false,
                    });
                }
                admittedCalls++;
                if (isWrite) admittedWrites++;
                return resolveToolCall(tc);
            }),
        );
        return { outcomes, timings: batchTimings, ms: Date.now() - startedAt };
    };

    /**
     * Fold one batch of outcomes into the loop state (counters, cards, UI
     * blocks) in call order, and hand each fenced result to `emit`.
     */
    const mergeOutcomes = (
        outcomes: readonly ToolOutcome[],
        emit: (outcome: ToolOutcome, fenced: string) => void,
    ): boolean => {
        // Failures count in a row: a round with a successful call starts over.
        const roundSucceeded = outcomes.some((o) => o.executed && !o.failed);
        if (roundSucceeded) failedCalls = 0;
        for (const outcome of outcomes) {
            // Once the failure cap is reached, the failing results themselves
            // tell the model to stop: that is the text it reads next.
            let content = outcome.content;
            if (outcome.failed && !roundSucceeded) {
                failedCalls++;
                if (failedCalls >= MAX_FAILED_TOOL_CALLS) content += FAILED_CAP_NOTE;
            }
            if (outcome.executed) {
                toolCallCount++;
                executedToolNames.push(outcome.name);
            }
            for (const row of outcome.media ?? []) {
                mediaByKey.set(mediaKey(row), row);
                const ref = mediaRef(row);
                if (ref) surfacedByRef.set(ref, row);
            }
            for (const block of outcome.ui ?? []) {
                if (uiBlocks.length >= MAX_UI_BLOCKS_PER_INVOCATION) break;
                // The model may ask the same help twice in one round: one button.
                if (
                    block.type === 'client_action' &&
                    uiBlocks.some((b) => JSON.stringify(b) === JSON.stringify(block))
                ) {
                    continue;
                }
                uiBlocks.push(block);
                onEvent?.({ type: 'ui', block });
            }
            for (const row of outcome.music ?? []) {
                musicByKey.set(musicKey(row), row);
            }
            // Fenced (P5) so the model treats it as data, mirroring
            // <user_message> — a tool result can carry attacker-influenced
            // text (an EPG/book/guide entry, a hostile overview).
            emit(outcome, fenceToolResult(outcome.name, content));
            toolResultChars += content.length;
        }
        return roundSucceeded;
    };

    // Tool calls whose need is certain run before round 1; their results sit in
    // front of the question so one model round can answer.
    if (prefetch && prefetch.length > 0) {
        rounds = 1; // read tools only: confirmRequired stays false, events say round 1
        const { outcomes, timings, ms } = await runToolBatch(
            prefetch.map((p, i) => ({
                id: `prefetch-${i}`,
                name: p.name,
                argumentsJson: JSON.stringify(p.args ?? {}),
            })),
        );
        rounds = 0;
        prefetchTimings.push(...timings);
        prefetchMs = ms;
        const fencedResults: string[] = [];
        mergeOutcomes(outcomes, (_o, fenced) => fencedResults.push(fenced));
        const last = messages.at(-1);
        if (last?.role === 'user' && fencedResults.length > 0) {
            const at = last.content.indexOf('<user_message>');
            if (at >= 0) {
                messages[messages.length - 1] = {
                    role: 'user',
                    content: `${last.content.slice(0, at)}Already looked up for this question:\n${fencedResults.join('\n')}\n${last.content.slice(at)}`,
                };
            }
        }
    }

    for (let round = 0; round < maxRounds; round++) {
        rounds = round + 1;
        onEvent?.({ type: 'round', round: rounds });
        inputCharsAllRounds += systemChars + toolSchemaChars + JSON.stringify(messages).length;
        // Last allowed round after tools ran: write the answer now. Saves the
        // extra forced round a capped loop would otherwise need.
        const answerNow =
            answerWithoutTools || (answerOnLastRound && round > 0 && round === maxRounds - 1);
        const result = await runModel({
            system: systemPrompt,
            messages,
            tools: toolDefs,
            toolChoice: answerNow ? 'none' : 'auto',
            maxOutputTokens: maxCompletionTokens,
            suppressThinking: answerNow ? true : suppressThinking,
        });

        noteModelCall(result);
        warnIfNoUsage(result.usageMissing);
        inputTokens += result.usage.inputTokens;
        outputTokens += result.usage.outputTokens;
        if (result.thinking) thinkingParts.push(result.thinking);

        if (answerNow) {
            // tool_choice 'none': tool calls from a model that ignored it are
            // not run. Text is the answer; none goes to the forced round below.
            if (result.text.trim() !== '') return finalize(result.text);
            break;
        }

        if (result.toolCalls.length === 0) {
            if (result.text.trim() !== '') return finalize(result.text);
            // No tool call and no text: the model spent its output budget on
            // reasoning (Qwen does). Leave the loop for one more answer with
            // reasoning off instead of showing a "could not generate" fallback.
            logger?.info('Assistant tool loop round ended without text; forcing final answer');
            break;
        }

        // Model wants to call tools — append its turn (replayed verbatim so a
        // thinking backend keeps its blocks), then resolve each call.
        messages.push({
            role: 'assistant_tools',
            toolCalls: result.toolCalls,
            providerRaw: result.providerRaw,
        });

        // Execute this round's calls in PARALLEL, but append tool-result
        // messages and merge media/music in the ORIGINAL call order so the
        // conversation the model sees next is deterministic.
        const batch = await runToolBatch(result.toolCalls);
        const outcomes = batch.outcomes;
        const timing = roundTimings.at(-1);
        if (timing) {
            roundTimings[roundTimings.length - 1] = {
                ...timing,
                tools: batch.timings,
                toolsMs: batch.ms,
            };
        }
        mergeOutcomes(outcomes, (outcome, fenced) => {
            messages.push({ role: 'tool', toolCallId: outcome.toolCallId, content: fenced });
        });
        const lastResult = messages.at(-1);
        if (afterToolResults && lastResult?.role === 'tool') {
            messages[messages.length - 1] = {
                ...lastResult,
                content: `${lastResult.content}\n${afterToolResults}`,
            };
        }

        // Too many failed calls: stop offering tools and go to the final answer.
        if (failedCalls >= MAX_FAILED_TOOL_CALLS) {
            logger?.warn('Assistant tool loop stopping: too many failed tool calls', {
                failedCalls,
                rounds,
            });
            break;
        }

        // A round of UI-only calls next to which the model already wrote its
        // answer: that text is the answer. Asking again would resend the whole
        // prompt to learn nothing new (see `AssistantTool.uiOnly`).
        const answeredAlongside =
            result.text.trim() !== '' &&
            outcomes.length > 0 &&
            outcomes.every(
                (o) =>
                    o.executed &&
                    toolsByName.get(o.name)?.uiOnly === true &&
                    // …and each one really put something on screen. After a
                    // refusal ("unknown refs") the model has to get another turn.
                    (o.ui?.length ?? 0) > 0,
            );
        if (answeredAlongside) return finalize(result.text);
    }

    // Round cap hit while still wanting tools, or a round ended empty — force a
    // final textual answer.
    logger?.info('Assistant tool loop forcing final answer', { maxRounds, rounds });
    rounds += 1;
    onEvent?.({ type: 'round', round: rounds });
    inputCharsAllRounds += systemChars + toolSchemaChars + JSON.stringify(messages).length;
    const forced = await runModel({
        system: systemPrompt,
        messages,
        // Pass the tools but forbid calling them, so the model must produce
        // a final textual answer.
        tools: toolDefs,
        toolChoice: 'none',
        maxOutputTokens: maxCompletionTokens,
        // Only writing is left to do: reasoning here is what used up the
        // budget of the empty answers this round exists to replace.
        suppressThinking: true,
    });
    noteModelCall(forced);
    warnIfNoUsage(forced.usageMissing);
    inputTokens += forced.usage.inputTokens;
    outputTokens += forced.usage.outputTokens;
    if (forced.thinking) thinkingParts.push(forced.thinking);
    // `rounds` was already bumped (and the round event emitted) before the
    // forced call above.

    if (forced.text.trim()) return finalize(forced.text);

    // Qwen now and then ends this round with no text at all (2026-12-17: 6 of
    // 24 prod-user questions). Ask once more, tools gone and the request
    // spelled out, before falling back to the localized "no answer" line.
    logger?.info('Assistant tool loop retrying an empty final answer', { rounds });
    rounds += 1;
    onEvent?.({ type: 'round', round: rounds });
    const retryMessages: NeutralMessage[] = [
        ...messages,
        { role: 'user', content: FINAL_ANSWER_NUDGE },
    ];
    inputCharsAllRounds += systemChars + JSON.stringify(retryMessages).length;
    const retry = await runModel({
        system: systemPrompt,
        messages: retryMessages,
        maxOutputTokens: maxCompletionTokens,
        suppressThinking: true,
    });
    noteModelCall(retry);
    warnIfNoUsage(retry.usageMissing);
    inputTokens += retry.usage.inputTokens;
    outputTokens += retry.usage.outputTokens;
    return finalize(retry.text);
}

/** The retry turn after an empty final round. Plain text, never shown to the user. */
export const FINAL_ANSWER_NUDGE =
    'Answer my question now in plain text, using only the tool results above. Do not call tools.';

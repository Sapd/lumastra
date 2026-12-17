// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Writes the taste narrative in the background (see `narrative.ts` for what the
 * model receives and how its answer is checked).
 *
 * WHEN. Not nightly: `getDossierText` calls {@link maybeScheduleNarrative} when
 * it builds the LARGE dossier on a cache miss. Nothing is awaited in the
 * request path; the current question uses whatever narrative is stored.
 * Guards, all of which must hold: the dossier is on for this user, the
 * narrative section is not deleted, every facts section loaded, the user has
 * some history, the stored narrative is missing or older than 7 days, no
 * generation for this user is running (single flight, in process) and none was
 * attempted in the last 6 hours (a failure counts, so a bad model answer is
 * not retried on every question). A shared surface never reaches this code.
 *
 * The call takes no admission slot; its tokens are added to the user's daily
 * usage (without counting a message), like the history-summary call.
 *
 * @module server/assistant/assistant-dossier/narrative-service
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';
import { cacheManager, CACHE_NAMESPACES } from '$lib/server/cache/index.js';
import { getAiConfig } from '$lib/server/config/domains/ai.js';
import { Logger } from '$lib/server/utils/logger.js';
import { GenreService } from '$lib/server/services/genre.service.js';
import {
    searchAccessBoundary,
    type SearchAccessContext,
} from '$lib/server/utils/search-access-context.js';
import { buildLibraryAccessFilter } from '$lib/server/database/queries/builders/library-access.builder.js';
import { buildAgeRatingFilter } from '$lib/server/database/queries/builders/age-rating.builder.js';
import { deniesEverything } from '$lib/server/database/queries/builders/media-access-boundary.js';
import { setDossierNarrative } from '$lib/server/database/queries/assistant-dossier.queries.js';
import {
    getDailyTokenUsage,
    recordChatTokenUsage,
} from '$lib/server/database/queries/assistant-rag.queries.js';
import { getChatProvider } from '../assistant-provider/index.js';
import type { ChatProvider } from '../assistant-provider/types.js';
import type { DossierFacts } from './facts.js';
import {
    buildNarrativeInput,
    EMPTY_TASTE_LABELS,
    hasNarrativeHistory,
    isContentTag,
    tasteTitleIds,
    validateNarrative,
    type NarrativeLanguage,
    type TasteLabels,
} from './narrative.js';

const logger = Logger.for('AssistantDossierNarrative');

export const NARRATIVE_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
export const NARRATIVE_ATTEMPT_GAP_MS = 6 * 60 * 60 * 1000;
const MAX_TOKENS = 200;
const CALL_TIMEOUT_MS = 30_000;

/**
 * The attempt time lives in Valkey (key per user, 6 h TTL) so the throttle holds
 * across pods and restarts. It is stored WITHOUT the user scope on purpose: a
 * settings change drops the user's dossier cache and must not reopen the gate.
 */
const attemptKey = (userId: string): string => `narrative-attempt:${userId}`;
const attempts = () => cacheManager.for(CACHE_NAMESPACES.assistantDossier);

/** In process: one generation per user at a time. */
const running = new Set<string>();
const pending = new Set<Promise<void>>();

/** Forget the throttle of one user ("write it again" on the knowledge page). */
export async function resetNarrativeAttempt(userId: string): Promise<void> {
    try {
        await attempts().delete(attemptKey(userId));
    } catch {
        // The key expires after 6 h anyway.
    }
}

/** Wait for every running generation (tests). */
export async function narrativeIdle(): Promise<void> {
    while (pending.size > 0) await Promise.allSettled([...pending]);
}

export function resetNarrativeForTests(): void {
    running.clear();
    pending.clear();
}

/**
 * Genre and tag counts over the given titles, through the caller's access
 * boundary (the ids already passed it in the facts; it is applied again so this
 * query is safe on its own).
 */
export async function loadTasteLabels(
    sql: postgres.Sql,
    ids: readonly string[],
    accessCtx: SearchAccessContext,
): Promise<TasteLabels> {
    const access = searchAccessBoundary(accessCtx);
    if (ids.length === 0 || deniesEverything(access)) return EMPTY_TASTE_LABELS;
    const lib = () => buildLibraryAccessFilter(sql, access.library, 'mi');
    const age = () => buildAgeRatingFilter(sql, access.age, 'mi');
    const rows = await sql<{ kind: string; label: string; n: number }[]>`
        WITH titles AS (
            SELECT mi.id
              FROM media_items mi
             WHERE mi.id IN ${sql([...ids])}
               AND mi.status = 'active'
               AND mi.media_type IN ('movie', 'tv')
               ${lib()}
               ${age()}
        ),
        labels AS (
            SELECT pm.media_id, 'genre' AS kind, g->>'id' AS label
              FROM provider_metadata pm
              JOIN titles t ON t.id = pm.media_id
              CROSS JOIN LATERAL jsonb_array_elements(
                  CASE WHEN jsonb_typeof(pm.metadata->'genres') = 'array'
                       THEN pm.metadata->'genres' ELSE '[]'::jsonb END) AS g
             WHERE g->>'id' ~ '^[0-9]+$'
            UNION ALL
            SELECT pm.media_id, 'tag', lower(kw)
              FROM provider_metadata pm
              JOIN titles t ON t.id = pm.media_id
              CROSS JOIN LATERAL jsonb_array_elements_text(
                  CASE WHEN jsonb_typeof(pm.metadata->'keywords') = 'array'
                       THEN pm.metadata->'keywords' ELSE '[]'::jsonb END) AS kw
            UNION ALL
            SELECT pm.media_id, 'tag', lower(kw)
              FROM provider_metadata pm
              JOIN titles t ON t.id = pm.media_id
              CROSS JOIN LATERAL jsonb_array_elements_text(
                  CASE WHEN jsonb_typeof(pm.metadata->'mdblist_keywords') = 'array'
                       THEN pm.metadata->'mdblist_keywords' ELSE '[]'::jsonb END) AS kw
        )
        SELECT kind, label, count(DISTINCT media_id)::int AS n
          FROM labels
         GROUP BY kind, label
         ORDER BY n DESC, label ASC
         LIMIT 400
    `;
    const total = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM media_items mi
         WHERE mi.id IN ${sql([...ids])} AND mi.status = 'active'
           AND mi.media_type IN ('movie', 'tv') ${lib()} ${age()}
    `;
    const genres = new Map<string, number>();
    const tags: TasteLabels['tags'] = [];
    for (const row of rows) {
        if (row.kind === 'genre') {
            const name = GenreService.getGenreName(Number(row.label));
            if (name && name !== 'Unknown') genres.set(name, (genres.get(name) ?? 0) + row.n);
        } else if (isContentTag(row.label) && row.n >= 2) {
            tags.push({ label: row.label, count: row.n });
        }
    }
    return {
        genres: [...genres.entries()]
            .map(([label, count]) => ({ label, count }))
            .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
        tags: tags.slice(0, 20),
        titles: total[0]?.n ?? 0,
    };
}

export interface ScheduleNarrativeArgs {
    sql: postgres.Sql;
    userId: UserId;
    accessCtx: SearchAccessContext;
    facts: DossierFacts;
    size: 'compact' | 'large';
    settings: {
        disabled: boolean;
        hiddenSections: readonly string[];
        narrative?: string | null;
        narrativeBuiltAt?: Date | null;
        version: number;
    };
    /** UI locale ("de", "en-GB"); anything but German writes English. */
    locale?: string;
    isAdmin?: boolean;
    /** Called after a narrative was stored (the caller drops its cache). */
    onStored?: () => Promise<void>;
}

/** Whether a narrative should be written now (everything but the in-flight and throttle state). */
export function narrativeDue(
    args: Pick<ScheduleNarrativeArgs, 'facts' | 'size' | 'settings'>,
): boolean {
    const { facts, size, settings } = args;
    if (size !== 'large') return false;
    if (settings.disabled || settings.hiddenSections.includes('narrative')) return false;
    if (facts.failedSections.length > 0 || !hasNarrativeHistory(facts)) return false;
    const builtAt = settings.narrativeBuiltAt?.getTime();
    return (
        !settings.narrative || builtAt === undefined || Date.now() - builtAt > NARRATIVE_REFRESH_MS
    );
}

export type NarrativeOutcome = { stored: true } | { stored: false; reason: string };

/**
 * One generation: ask, record tokens, validate, store. Never throws. The text
 * is never logged, only the reason a rejected answer was dropped.
 */
export async function generateNarrative(
    args: ScheduleNarrativeArgs,
    deps: { provider?: ChatProvider } = {},
): Promise<NarrativeOutcome> {
    const { sql, userId } = args;
    try {
        const labels = await loadTasteLabels(sql, tasteTitleIds(args.facts), args.accessCtx).catch(
            () => EMPTY_TASTE_LABELS,
        );
        const language: NarrativeLanguage = args.locale?.trim().toLowerCase().startsWith('de')
            ? 'de'
            : 'en';
        const input = buildNarrativeInput(args.facts, labels, language);
        const provider = deps.provider ?? getChatProvider();
        const result = await provider.createChat(
            {
                system: input.system,
                messages: [{ role: 'user', content: input.user }],
                maxOutputTokens: MAX_TOKENS,
                suppressThinking: true,
            },
            { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) },
        );
        try {
            await recordChatTokenUsage(
                sql,
                userId,
                args.isAdmin === true,
                result.usage.inputTokens + result.usage.outputTokens,
                false,
            );
        } catch {
            logger.warn('Narrative token usage could not be recorded');
        }
        const verdict = validateNarrative(result.text ?? '');
        if (!verdict.ok) {
            logger.info('Assistant narrative rejected', { reason: verdict.reason });
            return { stored: false, reason: verdict.reason };
        }
        const stored = await setDossierNarrative(sql, userId, verdict.text, args.settings.version);
        if (!stored) {
            logger.info('Assistant narrative dropped: settings changed meanwhile');
            return { stored: false, reason: 'settings_changed' };
        }
        logger.debug('Assistant narrative stored', { chars: verdict.text.length });
        await args.onStored?.().catch(() => undefined);
        return { stored: true };
    } catch (err) {
        logger.warn('Assistant narrative could not be written', {
            error: err instanceof Error ? err.message : String(err),
        });
        return { stored: false, reason: 'error' };
    }
}

/** The user already spent today's token budget: no background call on top of it. */
async function overBudget(args: ScheduleNarrativeArgs): Promise<boolean> {
    const ai = getAiConfig();
    const budget = args.isAdmin
        ? ai.assistantDailyTokenLimitAdmin
        : ai.assistantDailyTokenLimitUser;
    return (await getDailyTokenUsage(args.sql, args.userId)) >= budget;
}

/**
 * Start a background generation when one is due. Resolves with whether one
 * started, once that is decided; the model call itself runs on in the
 * background. Never throws, never awaits the model.
 */
export async function maybeScheduleNarrative(
    args: ScheduleNarrativeArgs,
    deps: { provider?: ChatProvider } = {},
): Promise<boolean> {
    if (!narrativeDue(args)) return false;
    const id = String(args.userId);
    if (running.has(id)) return false;
    running.add(id);
    try {
        // Fail closed: when the throttle cannot be read, do not spend tokens.
        if ((await attempts().get(attemptKey(id))) !== null) throw new Error('throttled');
        if (await overBudget(args)) throw new Error('over budget');
        await attempts().set(attemptKey(id), Date.now(), NARRATIVE_ATTEMPT_GAP_MS);
    } catch {
        running.delete(id);
        return false;
    }
    const job = generateNarrative(args, deps)
        .then(() => undefined)
        .finally(() => {
            running.delete(id);
            pending.delete(job);
        });
    pending.add(job);
    return true;
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Folder identity audit: a library movie/series must carry the TMDB id its
 * files' folder names.
 *
 * Why it exists: migration 5.1.0 copied Jellyfin's TMDB guesses into
 * `external_ids`; the scanner later attached the folder's correct `[imdbid-tt…]`
 * tag to the same row, TMDB metadata sync retitled the row to the wrong show,
 * and a later sync created a fileless twin with the correct TMDB id. Nothing
 * compared a row's TMDB id with its folder's id tag.
 *
 * For every active movie/series with files whose top folder carries an id tag
 * (`imdbid-tt…`, `tmdbid-N`, `tvdbid-N`), this asks TMDB which title of the
 * SAME media type the tag names (`/find`, or the tmdbid tag directly) and acts
 * only on an unambiguous answer that differs from the row's TMDB id:
 *
 *   - the row's TMDB id is `manual`      → left alone
 *   - the correct id sits on a fileless row → the wrong id goes, the twin is
 *     merged into the row with files (one transaction, then the merge hooks)
 *   - the correct id sits on a row WITH files → nothing is touched; the row's
 *     file gets an identity-conflict scan issue for an operator to resolve
 *   - nobody holds the correct id        → the row's id is replaced through
 *     CatalogService (which re-syncs metadata)
 *
 * A repaired row also loses its anilist/mal ids tagged `fribb-anime-lists`:
 * they were derived from the wrong TMDB id and the mapper derives them again.
 *
 * What stays untouched: `/find` empty or failing (Dragon Ball Z, a Scrubs
 * revival), a result of another media type or an episode (an Animatrix tv row
 * against a movie hit), several results, tags that disagree with each other,
 * and a row that already holds the answer.
 */

import type postgres from 'postgres';
import { withTx } from '$lib/server/database/with-tx.js';
import { Logger } from '$lib/server/utils/logger.js';
import {
    findTmdbIdHolder,
    listFolderIdentityAuditRows,
    lockPairForIdentityMerge,
    markFolderIdentityChecked,
    type FolderIdentityAuditRow,
} from '$lib/server/database/queries/folder-identity-audit.queries.js';
import { hasActiveLibraryScan } from '$lib/server/database/queries/admin-media.queries.js';
import { recordFileScanIssue } from '$lib/server/database/queries/media-files.queries.js';
import { parseMediaFilename } from '$lib/server/utils/filename-parser.js';
import { createCatalogService } from './catalog.service.js';
import { MediaDeletionService } from './media-deletion.service.js';
import { MediaLifecycleService } from './media-lifecycle.service.js';
import { tmdbApi, TmdbApiError } from '$lib/server/providers/implementations/tmdb/client.js';

const logger = Logger.for('FolderIdentityAudit');

/** Source tag of the ids this audit writes. */
export const FOLDER_ID_AUDIT_SOURCE = 'folder-id-audit';
/** Source of the anilist/mal ids the anime mapper derives from a TMDB id. */
const FRIBB_SOURCE = 'fribb-anime-lists';

const BATCH_SIZE = 200;
const FIND_CONCURRENCY = 2;
export const FOLDER_ID_AUDIT_DEFAULT_BUDGET_MS = 50 * 60_000;

export interface FolderIdTags {
    imdb?: string;
    tmdb?: string;
    tvdb?: string;
}

/**
 * Id tags in a folder (or file) name, as the scanner reads them: `[imdbid-tt…]`,
 * `{imdb-tt…}`, `[tmdbid-N]`, `[tvdbid-N]` (separators `-`, `_`, space, `=`).
 * imdb and tmdb go through the scanner's own parser; it only strips tvdb tags,
 * so that one is read here with the same pattern.
 */
export function parseFolderIdTags(name: string): FolderIdTags {
    const parsed = parseMediaFilename(name);
    const tvdb = name.match(/[{[]\s*tvdb(?:id)?[-_ =]?(\d+)[^}\]]*[}\]]/i)?.[1];
    return {
        ...(parsed.imdbId ? { imdb: parsed.imdbId } : {}),
        ...(parsed.tmdbId ? { tmdb: parsed.tmdbId } : {}),
        ...(tvdb ? { tvdb } : {}),
    };
}

export interface TmdbFindAnswer {
    movie_results: { id: number }[];
    tv_results: { id: number }[];
}

/**
 * The TMDB seam: tests replace it. Both calls THROW when TMDB could not answer
 * (HTTP error, 429, timeout): "nothing found" and "could not ask" must stay
 * apart, or one tag alone would be trusted when another lookup failed.
 */
export interface FolderIdentityAuditDeps {
    isAvailable(): boolean;
    find(source: 'imdb_id' | 'tvdb_id', id: string): Promise<TmdbFindAnswer>;
    /** Whether TMDB has this id for the media type; `false` means TMDB answered 404. */
    tmdbIdExists(mediaType: 'movie' | 'tv', id: string): Promise<boolean>;
}

const tmdbDeps: FolderIdentityAuditDeps = {
    isAvailable: () => tmdbApi.isAvailable(),
    find: (source, id) => tmdbApi.findByExternalIdStrict(id, source),
    tmdbIdExists: async (mediaType, id) => {
        const tmdbId = Number(id);
        if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0) return false;
        try {
            if (mediaType === 'movie') await tmdbApi.getMovieDetails(tmdbId);
            else await tmdbApi.getTVShowDetails(tmdbId);
            return true;
        } catch (err) {
            if (err instanceof TmdbApiError && err.status === 404) return false;
            throw err;
        }
    },
};

export type FolderIdentityOutcome =
    | 'untouched'
    | 'no-evidence'
    | 'ambiguous'
    | 'manual'
    | 'replaced'
    | 'merged'
    | 'would-replace'
    | 'would-merge'
    | 'conflict-other-has-files'
    | 'already-checked'
    | 'deferred'
    | 'error';

export interface FolderIdentityAuditResult {
    status: 'completed' | 'tmdb-unavailable' | 'stopped';
    dryRun: boolean;
    examined: number;
    /** TMDB requests this run (find + id checks); bounded by `maxLookups`. */
    lookups: number;
    outcomes: Record<FolderIdentityOutcome, number>;
}

type ResolveResult =
    | { kind: 'target'; tmdbId: string }
    | { kind: 'none' }
    | { kind: 'ambiguous' }
    /** A lookup failed: no verdict, try again next run. */
    | { kind: 'unknown' };

/** Rows unchanged since their last check are skipped for this long. */
const RECHECK_AFTER_MS = 60 * 86_400_000;
export const FOLDER_ID_AUDIT_DEFAULT_MAX_LOOKUPS = 3000;

interface RunContext {
    find: (source: 'imdb_id' | 'tvdb_id', id: string) => Promise<TmdbFindAnswer>;
    exists: (mediaType: 'movie' | 'tv', id: string) => Promise<boolean>;
    dryRun: boolean;
    /** Test hook: runs between the answer being known and the write. */
    beforeWrite?: () => Promise<void>;
}

/** Share one in-flight/finished answer per key, but forget a failure so the next row asks again. */
function memoize<T>(
    cache: Map<string, Promise<T>>,
    key: string,
    ask: () => Promise<T>,
): Promise<T> {
    let answer = cache.get(key);
    if (!answer) {
        answer = ask();
        cache.set(key, answer);
        answer.catch(() => cache.delete(key));
    }
    return answer;
}

export async function auditFolderIdentities(
    sql: postgres.Sql,
    opts: {
        dryRun?: boolean;
        budgetMs?: number;
        signal?: AbortSignal;
        /** TMDB requests allowed this run; the next run carries on (checked rows are marked). */
        maxLookups?: number;
        /** Test seam: runs after a repair is decided, before it is written. */
        beforeWrite?: () => Promise<void>;
    } = {},
    deps: FolderIdentityAuditDeps = tmdbDeps,
): Promise<FolderIdentityAuditResult> {
    const dryRun = opts.dryRun ?? false;
    const deadline = Date.now() + (opts.budgetMs ?? FOLDER_ID_AUDIT_DEFAULT_BUDGET_MS);
    const maxLookups = opts.maxLookups ?? FOLDER_ID_AUDIT_DEFAULT_MAX_LOOKUPS;
    const outcomes = emptyOutcomes();
    const result: FolderIdentityAuditResult = {
        status: 'completed',
        dryRun,
        examined: 0,
        lookups: 0,
        outcomes,
    };
    if (!deps.isAvailable()) {
        result.status = 'tmdb-unavailable';
        logger.info('TMDB is not configured; folder identity audit skipped');
        return result;
    }

    // One answer per (source, id) for the whole run: a show's several folders, or a
    // movie in two library paths, ask TMDB once. Failures are not remembered.
    const findCache = new Map<string, Promise<TmdbFindAnswer>>();
    const existsCache = new Map<string, Promise<boolean>>();
    const ctx: RunContext = {
        dryRun,
        beforeWrite: opts.beforeWrite,
        find: (source, id) =>
            memoize(findCache, `${source}:${id}`, () => {
                result.lookups++;
                return deps.find(source, id);
            }),
        exists: (mediaType, id) =>
            memoize(existsCache, `${mediaType}:${id}`, () => {
                result.lookups++;
                return deps.tmdbIdExists(mediaType, id);
            }),
    };

    const stop = (): boolean =>
        !!opts.signal?.aborted || Date.now() >= deadline || result.lookups >= maxLookups;

    let after: string | null = null;
    let skippedForBudget = false;
    for (;;) {
        if (stop()) {
            result.status = 'stopped';
            break;
        }
        const rows = await listFolderIdentityAuditRows(sql, after, BATCH_SIZE);
        if (rows.length === 0) break;
        after = rows[rows.length - 1].id;
        await runPool(rows, FIND_CONCURRENCY, async (row) => {
            if (stop()) {
                skippedForBudget = true;
                return;
            }
            result.examined++;
            let outcome: FolderIdentityOutcome;
            try {
                outcome = await auditRow(sql, row, ctx);
            } catch (err) {
                outcome = 'error';
                logger.warn('Folder identity audit failed for one item', {
                    mediaId: row.id,
                    title: row.title,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
            outcomes[outcome]++;
        });
        if (skippedForBudget) {
            result.status = 'stopped';
            break;
        }
        if (rows.length < BATCH_SIZE) break;
    }
    return result;
}

/** What the audit looked at for a row: tags, and the TMDB id it held with its source. */
function signatureOf(
    row: FolderIdentityAuditRow,
    tags: FolderIdTags[],
    held: { id: string | null; source: string | null } = {
        id: row.tmdb_id,
        source: row.tmdb_source,
    },
): string {
    const sorted = tags.map((t) => `${t.imdb ?? ''}/${t.tmdb ?? ''}/${t.tvdb ?? ''}`).sort();
    return JSON.stringify([sorted, held.id, held.source]);
}

async function auditRow(
    sql: postgres.Sql,
    row: FolderIdentityAuditRow,
    ctx: RunContext,
): Promise<FolderIdentityOutcome> {
    const tags = row.folders.map((f) => parseFolderIdTags(f.top));
    if (!tags.some((t) => t.imdb || t.tmdb || t.tvdb)) return 'no-evidence';
    const sig = signatureOf(row, tags);
    if (
        row.audit_marker?.sig === sig &&
        Date.now() - Date.parse(row.audit_marker.at) < RECHECK_AFTER_MS
    ) {
        return 'already-checked';
    }
    const mark = async (
        outcome: FolderIdentityOutcome,
        markSig = sig,
    ): Promise<FolderIdentityOutcome> => {
        if (!ctx.dryRun) await markFolderIdentityChecked(sql, row.id, markSig);
        return outcome;
    };

    const resolved = await resolveTarget(row, tags, ctx);
    if (resolved.kind === 'unknown') return 'deferred';
    if (resolved.kind === 'none') return mark('no-evidence');
    if (resolved.kind === 'ambiguous') return mark('ambiguous');
    const target = resolved.tmdbId;
    if (row.tmdb_id === target) return mark('untouched');
    // An operator's choice outranks any folder tag.
    if (row.tmdb_source === 'manual') {
        logger.info('Folder id tag disagrees with a manually set TMDB id; leaving it', {
            mediaId: row.id,
            title: row.title,
            mediaType: row.media_type,
            heldTmdbId: row.tmdb_id,
            folderTmdbId: target,
        });
        return mark('manual');
    }

    const holder = await findTmdbIdHolder(sql, target, row.media_type);
    if (holder && holder.id !== row.id) {
        if (holder.has_files) {
            await recordConflict(sql, row, target, holder.id);
            return mark('conflict-other-has-files');
        }
        if (ctx.dryRun) {
            logDryRun('would-merge', row, target, holder.id);
            return 'would-merge';
        }
        // Merging deletes a row; a scan in flight could re-create it. Wait for
        // the next run.
        if (await hasActiveLibraryScan(sql)) {
            logger.info('Library scan running; deferring the twin merge to the next run', {
                mediaId: row.id,
                twinId: holder.id,
            });
            return 'deferred';
        }
        await ctx.beforeWrite?.();
        return mergeTwin(sql, row, target, holder.id);
    }

    if (ctx.dryRun) {
        logDryRun('would-replace', row, target);
        return 'would-replace';
    }
    await ctx.beforeWrite?.();
    const outcome = await replaceId(sql, row, target);
    return outcome === 'replaced'
        ? mark(outcome, signatureOf(row, tags, { id: target, source: FOLDER_ID_AUDIT_SOURCE }))
        : outcome;
}

/** A dry run names what it would change, so a run can be checked before it writes. */
function logDryRun(
    outcome: 'would-merge' | 'would-replace',
    row: FolderIdentityAuditRow,
    target: string,
    twinId?: string,
): void {
    logger.info('Folder identity audit dry run', {
        outcome,
        mediaId: row.id,
        title: row.title,
        mediaType: row.media_type,
        fromTmdb: row.tmdb_id,
        toTmdb: target,
        folder: row.folders[0]?.top,
        ...(twinId ? { twinId } : {}),
    });
}

async function resolveTarget(
    row: FolderIdentityAuditRow,
    tags: FolderIdTags[],
    ctx: RunContext,
): Promise<ResolveResult> {
    const ids = new Set<string>();
    try {
        for (const tag of tags) {
            // A tmdbid tag counts only when TMDB has that id for THIS row's media
            // type (a movie id in a series folder is a typo, not evidence).
            if (tag.tmdb && (await ctx.exists(row.media_type, tag.tmdb))) ids.add(tag.tmdb);
            const lookups: ['imdb_id' | 'tvdb_id', string][] = [];
            if (tag.imdb) lookups.push(['imdb_id', tag.imdb]);
            // TMDB indexes TVDB ids for series only.
            if (tag.tvdb && row.media_type === 'tv') lookups.push(['tvdb_id', tag.tvdb]);
            for (const [source, id] of lookups) {
                const answer = await ctx.find(source, id);
                // Same media type only: a movie hit for a tv row (or an episode) is
                // another kind of title, not an answer for this row.
                const hits = row.media_type === 'movie' ? answer.movie_results : answer.tv_results;
                if (hits.length > 1) return { kind: 'ambiguous' };
                if (hits.length === 1) ids.add(String(hits[0].id));
            }
        }
    } catch (err) {
        // One failed lookup voids the verdict: the tags that did answer must not
        // be trusted alone.
        logger.info('TMDB lookup failed; the row is retried next run', {
            mediaId: row.id,
            error: err instanceof Error ? err.message : String(err),
        });
        return { kind: 'unknown' };
    }
    if (ids.size === 0) return { kind: 'none' };
    if (ids.size > 1) return { kind: 'ambiguous' };
    return { kind: 'target', tmdbId: [...ids][0] };
}

async function replaceId(
    sql: postgres.Sql,
    row: FolderIdentityAuditRow,
    target: string,
): Promise<FolderIdentityOutcome> {
    const catalog = createCatalogService(sql);
    // The upsert swaps the row's id for this provider and type in one transaction
    // and re-syncs metadata. `written: false` means a guard refused (a freshly
    // written id, a Keep classification): the next run looks again.
    const { written } = await catalog.upsertExternalIdDetailed(
        row.id,
        {
            provider: 'tmdb',
            id: target,
            mediaType: row.media_type,
            source: FOLDER_ID_AUDIT_SOURCE,
            confidence: 1,
        },
        row.tmdb_id === null,
    );
    if (!written) {
        logger.info('TMDB id replacement refused by a catalog guard; retrying next run', {
            mediaId: row.id,
            title: row.title,
            heldTmdbId: row.tmdb_id,
            folderTmdbId: target,
        });
        return 'deferred';
    }
    const dropped = await catalog.deleteExternalIdsForMediaBySource(
        row.id,
        ['anilist', 'mal'],
        FRIBB_SOURCE,
    );
    await resyncMetadata(row, target);
    logger.warn('Repaired TMDB id from folder id tag', {
        action: 'replace',
        mediaId: row.id,
        title: row.title,
        mediaType: row.media_type,
        before: row.tmdb_id,
        after: target,
        droppedAnimeIds: dropped,
    });
    return 'replaced';
}

/**
 * The row is another title now: enqueue its metadata sync (movie: tmdb-metadata-sync,
 * series: series-sync) so title, overview and children come from the new id. Not
 * `manual`, so a metadata lock is respected. Non-fatal: the identity event is the
 * fallback.
 */
async function resyncMetadata(row: FolderIdentityAuditRow, target: string): Promise<void> {
    try {
        await MediaLifecycleService.afterMatched(row.id, row.media_type, {
            enqueueMetadataSync: true,
            match: { provider: 'tmdb', externalId: target },
        });
    } catch (err) {
        logger.warn('Metadata re-sync after a TMDB id repair failed', {
            mediaId: row.id,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

class AuditStateChangedError extends Error {}

async function mergeTwin(
    sql: postgres.Sql,
    row: FolderIdentityAuditRow,
    target: string,
    twinId: string,
): Promise<FolderIdentityOutcome> {
    try {
        let dropped = 0;
        await withTx(sql, async (txRaw) => {
            const tx = txRaw as unknown as postgres.Sql;
            // Decide on the locked rows, not on the listing from minutes ago: a scan,
            // an operator or another merge may have changed either row since. A twin
            // that is dismissed or inactive is fine (it holds the id and has no
            // files); that is why the admin pair guard is not used here.
            const state = await lockPairForIdentityMerge(
                tx,
                row.id,
                twinId,
                row.media_type,
                target,
            );
            const stale =
                !state.keep ||
                state.keep.status !== 'active' ||
                state.keep.is_dismissed ||
                !state.keep.has_files ||
                !state.twin ||
                state.twin.has_files ||
                state.twin.media_type !== state.keep.media_type ||
                !state.twinHoldsTarget ||
                (state.keepTmdb?.external_id ?? null) !== row.tmdb_id ||
                state.keepTmdb?.source === 'manual';
            if (stale) throw new AuditStateChangedError();
            // Without hooks: the merge hooks below re-sync once, after the commit.
            const catalog = createCatalogService(tx, { skipLifecycleHooks: true });
            // The twin's ids move onto the row only where the row holds none of
            // that provider and type, so the wrong TMDB id (and the anime ids
            // derived from it) have to go first.
            if (row.tmdb_id !== null)
                await catalog.deleteExternalId(row.id, 'tmdb', row.media_type);
            dropped = await catalog.deleteExternalIdsForMediaBySource(
                row.id,
                ['anilist', 'mal'],
                FRIBB_SOURCE,
            );
            await MediaDeletionService.mergeIntoTx(tx, row.id, twinId);
        });
        await MediaDeletionService.runMergeHooks(sql, row.id, twinId);
        logger.warn('Repaired TMDB id from folder id tag', {
            action: 'merge-twin',
            mediaId: row.id,
            title: row.title,
            mediaType: row.media_type,
            before: row.tmdb_id,
            after: target,
            mergedTwinId: twinId,
            droppedAnimeIds: dropped,
        });
        return 'merged';
    } catch (err) {
        if (err instanceof AuditStateChangedError) {
            // The transaction rolled back: the row keeps its old id.
            logger.info('Rows changed since the audit looked; retrying next run', {
                mediaId: row.id,
                twinId,
            });
            return 'deferred';
        }
        throw err;
    }
}

/**
 * The correct row exists and has files of its own: two rows with files is a
 * human decision (merge by hand, or fix a tag). Same mechanism the scanner uses
 * for an identity conflict: an issue on the file, shown in file health.
 */
async function recordConflict(
    sql: postgres.Sql,
    row: FolderIdentityAuditRow,
    target: string,
    otherId: string,
): Promise<void> {
    const detail =
        `The folder names TMDB ${target}, but this ${row.media_type === 'movie' ? 'movie' : 'series'} holds ` +
        `${row.tmdb_id ?? 'no TMDB id'} and the item that holds ${target} (${otherId}) has files of its own. ` +
        'Nothing was changed. Merge the two items or fix the ID tag in the folder name.';
    logger.warn('Folder id tag names a TMDB id held by another item with files', {
        mediaId: row.id,
        title: row.title,
        mediaType: row.media_type,
        heldTmdbId: row.tmdb_id,
        folderTmdbId: target,
        otherId,
    });
    await recordFileScanIssue(sql, {
        filePath: row.folders[0].file,
        type: row.media_type === 'movie' ? 'movie_identity_conflict' : 'series_identity_conflict',
        detail,
    });
}

function emptyOutcomes(): Record<FolderIdentityOutcome, number> {
    return {
        untouched: 0,
        'already-checked': 0,
        'no-evidence': 0,
        ambiguous: 0,
        manual: 0,
        replaced: 0,
        merged: 0,
        'would-replace': 0,
        'would-merge': 0,
        'conflict-other-has-files': 0,
        deferred: 0,
        error: 0,
    };
}

async function runPool<T>(
    items: readonly T[],
    concurrency: number,
    work: (item: T) => Promise<void>,
): Promise<void> {
    let next = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (next < items.length) await work(items[next++]);
    });
    await Promise.all(workers);
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `create_request` tool: ask for ONE title that is not in the library yet.
 *
 * The only assistant action with an irreversible EXTERNAL side effect: it
 * files a real request with the server's request manager. So this tool never
 * files one. It resolves the title, checks everything that could refuse the
 * request (permission, requestability, TMDB id, an existing request) and
 * stores a pending action. The request is submitted by the confirm endpoint
 * when the user clicks Confirm on the card, and by nothing else.
 *
 * Until 2026-12-16 this was a two-phase tool (`confirmed: false`, then
 * `confirmed: true` in a later turn) guarded by `confirm-gate.ts`. A model's
 * "yes" is no longer part of the flow at all.
 *
 * The tool is not registered for a caller without `hasRequestPermission`.
 *
 * @module server/assistant/assistant-tools/create-request.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    createRequestMergedArgsSchema,
    type CreateRequestMergedArgs,
} from '../../../schemas/assistant-merged-tools.js';
import type postgres from 'postgres';
import { requestManager } from '$lib/server/services/request-manager.service.js';
import { getExternalIdsByMediaId } from '../../database/queries/media-lookup.queries.js';
import type { ExternalIds } from '$lib/types/api-common.js';
import { getExternalIdFor } from '$lib/utils/external-ids.js';
import { resolveTitleForWrite } from './resolve-title.js';
import { proposeAction, toWriteTarget } from './write-flow.js';
import {
    mediaRef,
    mediaYear,
    refuseAmbiguous,
    refuseNotFound,
    publicMediaType,
    refuseWritesDisabled,
    writeOk,
} from './write-result.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

const NOTHING_HAPPENED = 'NOTHING was requested.';

/** Providers `providerResolutionService.resolveToTmdb` can actually resolve. */
const RESOLVABLE_PROVIDERS = ['tmdb', 'imdb', 'tvdb'] as const;

function refuse(reason: string, note: string): AssistantToolExecuteResult {
    return { summaryForModel: JSON.stringify({ ok: false, reason, note }) };
}

export const createRequestTool: AssistantTool<CreateRequestMergedArgs> = {
    name: ASSISTANT_TOOL_NAMES.CREATE_REQUEST,
    description:
        'Request ONE title that is NOT in the library. This submits nothing: the user gets a card and only their click sends the request. A requested title is not watchable until the admin has added it.',
    argsSchema: createRequestMergedArgsSchema,
    writeClass: 'confirmed',

    async execute(
        args: CreateRequestMergedArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        if (!ctx.writesAllowed) return refuseWritesDisabled(NOTHING_HAPPENED);
        // Belt-and-braces: `buildAssistantTools` does not register this tool for
        // a caller without the permission, so the model should never see it.
        if (!requestManager.canRequest(ctx.user)) {
            return refuse(
                'not_permitted',
                `This user may not submit requests. ${NOTHING_HAPPENED}`,
            );
        }

        const resolved = await resolveTitleForWrite(ctx, args);
        if (resolved.kind === 'not_found') return refuseNotFound(args, NOTHING_HAPPENED);
        if (resolved.kind === 'ambiguous') {
            return refuseAmbiguous(resolved.candidates, NOTHING_HAPPENED);
        }

        const row = resolved.row;
        const mediaType = row.media_type;
        const target = {
            title: row.title,
            year: mediaYear(row),
            ref: mediaRef(row),
            mediaType: publicMediaType(row),
        };

        if (row.is_available) {
            return refuse(
                'already_available',
                `"${row.title}" is already in the library and can be watched now — no request needed. ${NOTHING_HAPPENED}`,
            );
        }
        if (!row.can_request) {
            return refuse(
                'not_requestable',
                `"${row.title}" cannot be requested on this server. ${NOTHING_HAPPENED}`,
            );
        }

        // Jellyseerr keys everything off TMDB. Roughly 4% of active rows carry no
        // TMDB primary id at all, so this is a real outcome, not a defensive branch.
        const externalIds = await readResolvableExternalIds(ctx.sql, row.media_id);
        if (!externalIds) {
            return refuse(
                'no_tmdb_id',
                `"${row.title}" has no TMDB id on record, so it cannot be requested. ${NOTHING_HAPPENED}`,
            );
        }

        const tmdbId = Number(getExternalIdFor(externalIds, 'tmdb'));
        if (Number.isFinite(tmdbId) && tmdbId > 0) {
            const existing = await requestManager.findExistingRequest(
                ctx.user.username,
                tmdbId,
                mediaType,
            );
            if (existing) {
                return writeOk({
                    action: 'noop',
                    alreadyRequested: true,
                    status: existing.status,
                    ...target,
                    note: `"${row.title}" has already been requested (status: ${existing.status}). It was NOT requested again. It is still not watchable until the admin has added it.`,
                });
            }
        }

        const quota = await requestManager.getRemainingQuota(ctx.user.username, mediaType);
        return proposeAction(ctx, {
            kind: 'create_request',
            payload: { item: toWriteTarget(row) },
            summary: `Request ${row.title}${target.year ? ` (${target.year})` : ''}`,
            display: { titles: [target.year ? `${row.title} (${target.year})` : row.title] },
            nothingHappened: NOTHING_HAPPENED,
            extra: { ...target, quota },
        });
    },
};

/**
 * External IDs for an already access-gated UUID, narrowed to the providers
 * `resolveToTmdb` understands.
 *
 * Read from the row rather than taken from `primary_ext_id`: the primary
 * provider is configurable and is not necessarily TMDB, and it is emphatically
 * not the model's to supply. Returns null when nothing resolvable is on file.
 */
export async function readResolvableExternalIds(
    sql: postgres.Sql,
    mediaId: string,
): Promise<ExternalIds | null> {
    const rows = await getExternalIdsByMediaId(sql, mediaId);
    const ids: ExternalIds = {};
    for (const provider of RESOLVABLE_PROVIDERS) {
        const match = rows.find((r) => r.provider === provider);
        if (match?.external_id) ids[provider] = match.external_id;
    }
    return Object.keys(ids).length > 0 ? ids : null;
}

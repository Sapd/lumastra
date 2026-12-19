// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Folder Identity Audit: weekly, compare each library movie/series' TMDB id
 * with the id tag of its files' folder and repair a row that carries another
 * title's id. The rules live in `folder-identity-audit.service.ts`.
 */

import { z } from 'zod';
import { defineTask } from '@sapd/lumastra-plugin-sdk';
import { registry } from '../../registry.js';
import {
    auditFolderIdentities,
    type FolderIdentityAuditResult,
} from '$lib/server/services/folder-identity-audit.service.js';

export const folderIdentityAuditInput = z
    .object({
        dryRun: z
            .boolean()
            .default(false)
            .describe('Count what would be repaired without changing anything'),
    })
    .strict();

export const folderIdentityAuditTask = defineTask<
    z.infer<typeof folderIdentityAuditInput>,
    FolderIdentityAuditResult
>({
    id: 'folder-identity-audit',
    name: 'Folder Identity Audit',
    purpose: 'maintenance',
    version: '1.0.0',
    processingVersion: 1,
    minAppVersion: '0.0.0',
    capabilities: { database: true },
    schedule: { every: '7d', runOnStartup: false },
    identityFor: (input) => (input.dryRun ? 'preview' : 'global'),
    scope: 'global',
    resourceClass: 'maintenance',
    quotas: { maxConcurrent: 1 },
    timeout: { hard: '60m', soft: '55m' },
    inputSchema: folderIdentityAuditInput,
    async execute(ctx) {
        const result = await auditFolderIdentities(ctx.sql, {
            dryRun: ctx.input.dryRun,
            signal: ctx.signal,
        });
        ctx.logger.info('Folder identity audit finished', {
            status: result.status,
            dryRun: result.dryRun,
            examined: result.examined,
            lookups: result.lookups,
            outcomes: result.outcomes,
        });
        const repaired = result.outcomes.replaced + result.outcomes.merged;
        return { success: true, itemsProcessed: repaired, result };
    },
});

registry.registerTask(folderIdentityAuditTask);

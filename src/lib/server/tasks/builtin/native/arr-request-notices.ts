// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Arr Request Notices: every few minutes, tell each full admin about new
 * pending Seerr requests, one in-app notification per request. Does nothing
 * unless FEATURE_ARR_ADMIN_TOOLS is on. The once-only rule lives in
 * `arr-admin-request-notices.service.ts`.
 */

import { z } from 'zod';
import { defineTask } from '@sapd/lumastra-plugin-sdk';
import { registry } from '../../registry.js';
import { notifyAdminsOfNewRequests } from '$lib/server/services/arr-admin-request-notices.service.js';

type NoticeInput = Record<string, unknown>;
type NoticeResult = { status: string; fresh: number; notified: number };

export const arrRequestNoticesTask = defineTask<NoticeInput, NoticeResult>({
    id: 'arr-request-notices',
    purpose: 'maintenance',
    name: 'Notify Admins of New Requests',
    version: '1.0.0',
    processingVersion: 1,
    minAppVersion: '0.0.0',

    // The database for the inbox rows; Seerr is reached through its own client.
    capabilities: { database: true },

    schedule: { every: '3m', runOnStartup: false },

    identityFor: () => 'global',
    scope: 'global',
    resourceClass: 'maintenance',

    inputSchema: z.object({}).passthrough(),

    timeout: { hard: '2m', soft: '90s' },

    async execute(ctx) {
        if (ctx.signal.aborted) {
            return {
                success: true,
                itemsProcessed: 0,
                stopReason: 'aborted',
                result: { status: 'aborted', fresh: 0, notified: 0 },
            };
        }
        const result = await notifyAdminsOfNewRequests({ signal: ctx.signal });
        return { success: true, itemsProcessed: result.notified, result };
    },
});

registry.registerTask(arrRequestNoticesTask);

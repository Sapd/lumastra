// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * livetv-picks: hourly, recompute every Live TV viewer's home-page picks
 * (clubs, leagues, shows and channel habits matched against the next 36
 * hours of the guide). The home page only reads the stored rows. Also prunes
 * old programme views and dismissals. See
 * `services/livetv/livetv-picks/livetv-picks.service.ts`.
 */

import { z } from 'zod';
import { defineTask } from '@sapd/lumastra-plugin-sdk';
import { registry } from '../../registry.js';

const inputSchema = z.object({}).passthrough();

export const liveTvPicksTask = defineTask<
    z.infer<typeof inputSchema>,
    {
        users: number;
        usersWithPicks: number;
        picks: number;
        candidates: number;
        failedUsers: number;
        aborted: boolean;
    }
>({
    id: 'livetv-picks',
    visibility: 'system',
    purpose: 'maintenance',
    name: 'Live TV Picks',
    version: '1.0.0',
    processingVersion: 1,
    minAppVersion: '0.0.0',
    capabilities: { database: true },

    schedule: { every: '1h', runOnStartup: true },

    identityFor: () => 'global',
    scope: 'global',
    resourceClass: 'maintenance',
    inputSchema,
    timeout: { hard: '15m', soft: '10m' },

    async execute(ctx) {
        const { config } = await import('$lib/server/config.js');
        const empty = {
            users: 0,
            usersWithPicks: 0,
            picks: 0,
            candidates: 0,
            failedUsers: 0,
            aborted: false,
        };
        if (!config.FEATURE_LIVETV || config.LIVETV_SOURCE !== 'standalone')
            return { success: true, itemsProcessed: 0, result: empty };
        const { getDb } = await import('$lib/server/database/connection.js');
        const sql = getDb();
        if (!sql) return { success: false, itemsProcessed: 0, result: empty };
        const { computeAllLiveTvPicks } =
            await import('$lib/server/services/livetv/livetv-picks/livetv-picks.service.js');
        const stats = await computeAllLiveTvPicks(sql, { signal: ctx.signal });
        ctx.logger.info('Live TV picks computed', { ...stats });
        if (stats.aborted) {
            return {
                success: false,
                itemsProcessed: stats.users,
                result: stats,
                stopReason: 'aborted',
            };
        }
        return {
            success: stats.failedUsers === 0 || stats.failedUsers < stats.users,
            itemsProcessed: stats.users,
            result: stats,
        };
    },
});

registry.registerTask(liveTvPicksTask);

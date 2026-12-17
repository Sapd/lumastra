// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Reads what THIS caller may use, for `app_help`: the server's feature flags
 * plus the caller's own permissions (Live TV, requests, downloads, age
 * restriction). Kept apart from the registry so the registry stays pure.
 *
 * Each permission check mirrors the one the screen itself makes, so the
 * assistant never points to a button the user cannot see.
 *
 * @module server/assistant/app-help/app-help-gates
 */

import { config, features } from '$lib/server/config';
import type { UserContext } from '$lib/server/types.js';
import type { AppHelpOptions } from '../assistant-tools/app-help.tool.js';

export interface AppHelpCaller {
    user: UserContext;
    userIsAdmin: boolean;
    /** `accessCtx.liveTvAllowed`: the flag and the caller's permission. */
    liveTvAllowed: boolean;
    /** Caller may view the release calendar (not age-restricted). */
    calendarViewable: boolean;
}

/** A permission check that fails closed. */
async function settle(check: () => Promise<boolean>): Promise<boolean> {
    try {
        return await check();
    } catch {
        return false;
    }
}

export async function resolveAppHelpOptions(caller: AppHelpCaller): Promise<AppHelpOptions> {
    const { user } = caller;
    // Both checks need modules that read config at import time; load them only
    // when a UI-capable run gets here, and treat a failure as "not allowed".
    const canRequest = await settle(async () => {
        if (!features.requests) return false;
        const { requestManager } = await import('$lib/server/services/request-manager.service.js');
        return requestManager.canRequest(user);
    });
    const canDownload = await settle(async () => {
        const { canDownload: check } =
            await import('$lib/server/services/download-access.service.js');
        return check({
            userId: user.userId,
            username: user.username,
            isAdmin: caller.userIsAdmin,
        });
    });
    return {
        publicBaseUrl: config.PUBLIC_BASE_URL,
        gates: {
            jellyfinCompat: features.jellyfinCompat,
            subsonicCompat: features.subsonicCompat,
            deviceAuth: features.deviceAuth,
            calendar: features.calendar && caller.calendarViewable,
            liveTv: features.liveTV && caller.liveTvAllowed,
            watchTogether: features.watchTogether,
            requests: canRequest,
            downloads: canDownload,
            assistantKnowledge: features.assistantKnowledge,
            audiobooks: features.audiobooks,
            playlists: features.playlists,
            personalStats: features.personalStats,
        },
    };
}

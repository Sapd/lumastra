// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Drop the cached homepage chips (history and AI-written) of one user. The
 * entries are derived from the user's watch history and ratings and are stored
 * under the user id, so they must go when the user changes or forgets what the
 * assistant knows, and with the account.
 *
 * Dependency-light on purpose: the knowledge route and the erasure path import it.
 *
 * @module server/assistant/home-chips-cache
 */

import { cacheManager, CACHE_NAMESPACES } from '$lib/server/cache/index.js';
import { Logger } from '$lib/server/utils/logger.js';

const logger = Logger.for('AssistantHomeChipsCache');

export async function invalidateHomeChipsCache(userId: string): Promise<void> {
    try {
        await cacheManager.for(CACHE_NAMESPACES.assistantHomeChips).deleteUserCache(userId);
    } catch (err) {
        logger.warn('Assistant home chips cache could not be cleared', {
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

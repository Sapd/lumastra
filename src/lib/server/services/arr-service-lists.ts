// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Read-only list fetch from Radarr/Sonarr with a deadline, shared by the drift
 * report and the language report's "Open in" links. Only GET; nothing is written.
 */

import { ArrApiError } from '$lib/server/sonarr.js';
import { Logger } from '$lib/server/utils/logger.js';

const logger = Logger.for('ArrServiceLists');

export type ArrFetched =
    | { ok: true; list: unknown[] }
    | { ok: false; status: 'unreachable' | 'rejected_key' };

export async function fetchArrList(
    service: 'radarr' | 'sonarr',
    client: { getOrThrow: <T>(path: string) => Promise<T> },
    path: string,
    deadlineMs: number,
): Promise<ArrFetched> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'deadline'>((resolve) => {
        timer = setTimeout(() => resolve('deadline'), deadlineMs);
    });
    try {
        const outcome = await Promise.race([client.getOrThrow<unknown>(path), deadline]);
        if (outcome === 'deadline') {
            logger.warn('list fetch timed out', { service, deadlineMs });
            return { ok: false, status: 'unreachable' };
        }
        if (!Array.isArray(outcome)) {
            logger.warn('list fetch returned a non-list answer', { service });
            return { ok: false, status: 'unreachable' };
        }
        return { ok: true, list: outcome };
    } catch (error) {
        const httpStatus = error instanceof ArrApiError ? error.status : null;
        // Message and status only; never the request URL or headers.
        logger.warn('list fetch failed', {
            service,
            httpStatus,
            error: error instanceof Error ? error.name : 'unknown',
        });
        return {
            ok: false,
            status: httpStatus === 401 || httpStatus === 403 ? 'rejected_key' : 'unreachable',
        };
    } finally {
        clearTimeout(timer);
    }
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Admin awareness of pending Seerr requests: the count shown on the admin
 * "Requests" nav entry (`getAdminNavRequestCount`, the count itself lives in
 * arr-admin-requests.service.ts) and one in-app notification per new request
 * for each full admin. Everything here is behind FEATURE_ARR_ADMIN_TOOLS and
 * addressed to full admins only (moderators are not admins and get nothing).
 *
 * Seerr stays the source of truth; nothing about a request is stored here
 * beyond the notification row itself.
 *
 * ## One notification per request and admin, never a second
 *
 * Three layers, each covering a hole in the one before it:
 *
 *  1. Only requests created in the last 24 h are announced. Enabling the flag
 *     on an install with a long queue does not flood every admin, and a request
 *     that stays pending for days is never announced again.
 *  2. A Valkey claim `(request, admin)` taken before delivery. It survives an
 *     admin clearing their inbox (which deletes the rows). With Valkey down
 *     the claim is skipped and layer 3 alone decides.
 *  3. The notification row carries `coalesceKey = arr-request:<id>`: a probe
 *     (7-day window) skips a request the admin already holds, and the unique
 *     daily index from migration 16.191.0 stops a racing second writer.
 *
 * ## What happens to the claim after `publishUserEvent`
 *
 * `inserted`, `conflict` and `failed` keep the claim. `failed` means the insert
 * failed but the live SSE frame still went out (see publishUserEvent, step 2),
 * so retrying would toast the admin again every run. `not-applicable` (nothing
 * persisted or delivered) and a throw before delivery release it and are logged
 * as errors, so the next run retries.
 *
 * The notification reuses the `admin.broadcast` kind (no new kind: that would
 * change what GET /api/v1/server advertises). It is in-app only: no push, no
 * user webhook; operator forwarding never covers this kind. The payload keeps
 * requester and title as separate cleaned fields so the inbox renders the text
 * in each reader's locale; `title` is a baked fallback for the live frame.
 */

import { config } from '$lib/server/config.js';
import { getDb } from '$lib/server/database/connection.js';
import { cacheDel, isValkeyReadyFor, setIfNotExists } from '$lib/server/cache/valkey.js';
import { listEffectiveAdminIds } from '$lib/server/database/queries/access-groups.queries.js';
import { hasRecentNotificationWithCoalesceKey } from '$lib/server/database/queries/user-notifications.queries.js';
import {
    getPendingRequestCount,
    listPendingRequests,
    type PendingRequestCount,
} from '$lib/server/services/arr-admin-requests.service.js';
import { publishUserEvent } from '$lib/server/services/notification-events.service.js';
import {
    REQUESTER_MAX_CHARS,
    TITLE_MAX_CHARS,
    arrRequestNoticeTitle,
    cleanExternalText,
} from '$lib/server/services/arr-request-notice-text.js';
import { KIND_ADMIN_BROADCAST } from '$lib/shared/user-event-kinds.js';
import { appPath } from '$lib/shared/api-urls.js';
import { Logger } from '$lib/server/utils/logger.js';

const logger = Logger.for('ArrRequestNotices');

/** Only requests newer than this are announced. */
export const NEW_REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Claim lifetime; longer than the announce window. */
const CLAIM_TTL_SECONDS = 3 * 24 * 60 * 60;
/** A run announces at most this many requests; the rest wait for the next run. */
export const MAX_ANNOUNCED_PER_RUN = 25;

export type { PendingRequestCount };

/**
 * The count for the admin layout: null unless the flag is on and the viewer is a
 * full admin (the caller passes the decision of `localsIsAdmin`).
 */
export async function getAdminNavRequestCount(
    isFullAdmin: boolean,
): Promise<PendingRequestCount | null> {
    if (!isFullAdmin || !config.FEATURE_ARR_ADMIN_TOOLS) return null;
    return getPendingRequestCount();
}

export interface NoticeRunResult {
    status: 'disabled' | 'unavailable' | 'no-database' | 'aborted' | 'ok';
    /** New requests seen in the announce window. */
    fresh: number;
    /** Notifications written. */
    notified: number;
}

function parseTime(value: string): number | null {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
}

/**
 * Announce new pending requests to every full admin, oldest first. Safe to call
 * as often as wanted: see the module header for why nobody hears about a
 * request twice.
 */
export async function notifyAdminsOfNewRequests(
    opts: { now?: number; signal?: AbortSignal } = {},
): Promise<NoticeRunResult> {
    const now = opts.now ?? Date.now();
    const signal = opts.signal;
    if (!config.FEATURE_ARR_ADMIN_TOOLS) return { status: 'disabled', fresh: 0, notified: 0 };
    const sql = getDb();
    if (!sql) return { status: 'no-database', fresh: 0, notified: 0 };

    const listed = await listPendingRequests();
    if (!listed.ok) return { status: 'unavailable', fresh: 0, notified: 0 };

    // The list also carries requests Seerr marks failed (the "Couldn't be added" section);
    // those are not new requests and are never announced.
    const dated = listed.items
        .filter((item) => item.status === 'pending')
        .map((item) => ({ item, at: parseTime(item.requestedAt) }));
    const fresh = dated
        .filter(
            (d): d is { item: (typeof d)['item']; at: number } =>
                d.at !== null && now - d.at <= NEW_REQUEST_WINDOW_MS && d.at <= now + 60_000,
        )
        .sort((a, b) => a.at - b.at)
        .map((d) => d.item);
    const skippedOld = dated.length - fresh.length;
    if (skippedOld > 0) {
        logger.debug('Pending requests outside the announce window were not announced', {
            skipped: skippedOld,
            windowHours: NEW_REQUEST_WINDOW_MS / 3_600_000,
        });
    }
    if (fresh.length === 0) return { status: 'ok', fresh: 0, notified: 0 };

    const adminIds = await listEffectiveAdminIds(sql, config.ADMIN_GROUPS);
    if (adminIds.length === 0) return { status: 'ok', fresh: fresh.length, notified: 0 };

    const locale = config.FORCE_LOCALE === 'de' ? 'de' : 'en';
    let notified = 0;
    let announcedRequests = 0;
    let valkeyWarned = false;

    for (const item of fresh) {
        // The cap counts requests that actually produced a notice, so requests that
        // were announced on an earlier run cannot crowd out the ones after them.
        if (announcedRequests >= MAX_ANNOUNCED_PER_RUN) break;
        const coalesceKey = `arr-request:${item.id}`;
        const requester = cleanExternalText(item.requestedBy, REQUESTER_MAX_CHARS);
        const title = cleanExternalText(item.title, TITLE_MAX_CHARS);
        let announcedThis = false;

        for (const userId of adminIds) {
            if (signal?.aborted) return { status: 'aborted', fresh: fresh.length, notified };
            const claimKey = `v1:arr-request-notice:${item.id}:${userId}`;
            let claimed = false;
            try {
                if (isValkeyReadyFor(claimKey)) {
                    // false here means "somebody holds the claim"
                    if (!(await setIfNotExists(claimKey, '1', CLAIM_TTL_SECONDS))) continue;
                    claimed = true;
                } else if (!valkeyWarned) {
                    valkeyWarned = true;
                    logger.warn('Valkey unavailable: new-request notices rely on the database probe');
                }
                if (
                    await hasRecentNotificationWithCoalesceKey(sql, {
                        userId,
                        kind: KIND_ADMIN_BROADCAST,
                        coalesceKey,
                    })
                ) {
                    continue;
                }
                const outcome = await publishUserEvent({
                    userId,
                    kind: KIND_ADMIN_BROADCAST,
                    data: {
                        // `broadcastId` is required by the SSE frame contract
                        // (SseAdminBroadcastFrame). No `admin_broadcasts` row exists
                        // for it; the DB column stays null, so pin and recall joins
                        // never see these notices.
                        broadcastId: coalesceKey,
                        title: arrRequestNoticeTitle({ requester, title }, locale),
                        linkUrl: appPath('/admin/requests'),
                        coalesceKey,
                        arrRequestId: item.id,
                        arrRequester: requester,
                        arrTitle: title,
                    },
                    skipPush: true,
                    skipWebhook: true,
                });
                if (outcome === 'inserted') {
                    notified += 1;
                    announcedThis = true;
                } else if (outcome === 'not-applicable') {
                    logger.error('A new-request notice was not delivered', { requestId: item.id });
                    if (claimed) await cacheDel(claimKey).catch(() => 0);
                }
                // 'conflict' (row exists) and 'failed' (the live frame still went out)
                // keep the claim: see the module header.
            } catch (error) {
                logger.error('Could not notify an admin of a new request', {
                    requestId: item.id,
                    error: error instanceof Error ? error.message : String(error),
                });
                if (claimed) await cacheDel(claimKey).catch(() => 0);
            }
        }
        if (announcedThis) announcedRequests += 1;
    }
    return { status: 'ok', fresh: fresh.length, notified };
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Wording of the "new request" notice an admin gets (arr-admin-request-notices).
 * Kept apart from the service so the notification presenter can render the
 * text per recipient locale without importing the Seerr client.
 *
 * Requester name and title come from Seerr/TMDB, so they are external text:
 * they are cleaned and shortened before they are stored or shown.
 */

import { m } from '$lib/paraglide/messages.js';

export const REQUESTER_MAX_CHARS = 80;
export const TITLE_MAX_CHARS = 120;

/** Control characters, bidi controls/isolates, zero-width and BOM characters. */
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** Strip control and invisible formatting characters, collapse spaces, cap the length. */
export function cleanExternalText(value: unknown, maxChars: number): string {
    if (typeof value !== 'string') return '';
    const cleaned = value.replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim();
    const chars = Array.from(cleaned);
    return chars.length <= maxChars ? cleaned : `${chars.slice(0, maxChars - 1).join('')}…`;
}

/** "New request from X: Title" in the given locale; empty parts get a neutral word. */
export function arrRequestNoticeTitle(
    parts: { requester: string; title: string },
    locale: 'en' | 'de',
): string {
    return m.arr_request_notice_title(
        {
            requester: parts.requester || m.arr_request_notice_unknown_requester({}, { locale }),
            title: parts.title || m.arr_request_notice_unknown_title({}, { locale }),
        },
        { locale },
    );
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The year-in-review window, shared by the server (which year to compute) and
 * the browser (whether to ask at all). December shows the year that is ending;
 * January still shows the year just finished; every other month shows nothing.
 */
export function reviewYearFor(now: Date): number | null {
    const month = now.getMonth();
    if (month === 11) return now.getFullYear();
    if (month === 0) return now.getFullYear() - 1;
    return null;
}

/** A user needs at least this much viewing in the year for a review. */
export const YEAR_IN_REVIEW_MIN_SECONDS = 5 * 3600;
/** …and at least this many distinct titles. */
export const YEAR_IN_REVIEW_MIN_TITLES = 3;

/**
 * localStorage key of the per-device, per-account "closed, ask again tomorrow"
 * note. Per account so a second account on a shared browser keeps its popup.
 */
export function yearInReviewSnoozeKey(username: string): string {
    return `lumastra:year-in-review:snoozed-on:${username}`;
}

/**
 * localStorage key remembering the year this account chose "Don't show again"
 * for, so the launcher skips the request entirely afterwards. The server's
 * dismissal stays the source of truth (other devices ask once and learn it).
 */
export function yearInReviewDismissedKey(username: string): string {
    return `lumastra:year-in-review:dismissed-year:${username}`;
}

/** The local calendar day as YYYY-MM-DD, the unit the snooze is kept in. */
export function localDayKey(now: Date): string {
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${mm}-${dd}`;
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { modals } from '$lib/stores/modal.store';
import { dismissYearInReview } from '$lib/api/year-in-review';
import { toasts } from '$lib/stores/toast.store';
import * as m from '$lib/paraglide/messages';
import type { YearInReview } from '$lib/schemas/year-in-review';
import YearInReviewModal from './YearInReviewModal.svelte';

export interface OpenYearInReviewOptions {
    review: YearInReview;
    appName: string;
    /** The user already chose "Don't show again" for this year. */
    dismissed: boolean;
    /** Runs after "Don't show again" was saved. */
    onDismissed?: () => void;
    /** Runs whenever the popup closes, however it was closed. */
    onClosed?: () => void;
}

/** Open the year-in-review cards in the modal stack. */
export function openYearInReview(opts: OpenYearInReviewOptions): void {
    void modals.open(
        YearInReviewModal,
        {
            review: opts.review,
            appName: opts.appName,
            canDismiss: !opts.dismissed,
            // Resolves false when the choice could not be saved: the popup then
            // stays open so the user sees it failed and can try again.
            onDismiss: async (): Promise<boolean> => {
                const { error } = await dismissYearInReview(opts.review.year).catch(
                    (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }),
                );
                if (error) {
                    toasts.error(m.year_in_review_dismiss_failed());
                    return false;
                }
                opts.onDismissed?.();
                return true;
            },
        },
        {
            ariaLabel: m.year_in_review_title({ year: opts.review.year, appName: opts.appName }),
            onClosed: opts.onClosed,
        },
    );
}

<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  Opens the year-in-review popup by itself, once per day per device, in
  December and January, until the user chooses "Don't show again". Closing it
  any other way (outside click, Escape, X) only snoozes it on this device until
  the next day. Renders nothing.
-->
<script lang="ts">
    import { onMount } from 'svelte';
    import { page } from '$app/stores';
    import { modals } from '$lib/stores/modal.store';
    import { getYearInReview } from '$lib/api/year-in-review';
    import {
        localDayKey,
        reviewYearFor,
        yearInReviewDismissedKey,
        yearInReviewSnoozeKey,
    } from '$lib/shared/year-in-review';
    import { openYearInReview } from './open-year-in-review';

    function read(key: string): string | null {
        try {
            return localStorage.getItem(key);
        } catch {
            return null;
        }
    }

    function write(key: string, value: string): void {
        try {
            localStorage.setItem(key, value);
        } catch {
            // Storage blocked: the popup simply comes back on the next visit.
        }
    }

    onMount(() => {
        const username: string | undefined = $page.data?.user?.username;
        if ($page.data?.features?.yearInReview !== true || !username) return;
        const year = reviewYearFor(new Date());
        if (year === null) return;
        const snoozeKey = yearInReviewSnoozeKey(username);
        const dismissedKey = yearInReviewDismissedKey(username);
        if (read(snoozeKey) === localDayKey(new Date())) return;
        if (read(dismissedKey) === String(year)) return;
        let cancelled = false;
        // Let the page settle first; the popup is not what the user came for.
        const timer = setTimeout(async () => {
            const { data } = await getYearInReview().catch(() => ({ data: undefined }));
            if (cancelled || !data?.review) return;
            if (data.dismissed) {
                write(dismissedKey, String(data.review.year));
                return;
            }
            if (modals.hasAny) return;
            openYearInReview({
                review: data.review,
                appName: $page.data?.branding?.appName || 'Lumastra',
                dismissed: false,
                onDismissed: () => write(dismissedKey, String(data.review!.year)),
                onClosed: () => write(snoozeKey, localDayKey(new Date())),
            });
        }, 1500);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    });
</script>

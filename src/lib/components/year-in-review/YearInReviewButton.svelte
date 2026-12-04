<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  "Your 2026 in review" on the stats page, in December and January, when the
  feature is on and the year has a review. Works after "Don't show again" too.
-->
<script lang="ts">
    import { onMount } from 'svelte';
    import { page } from '$app/stores';
    import { Icon, Sparkles } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages';
    import { getYearInReview } from '$lib/api/year-in-review';
    import { reviewYearFor } from '$lib/shared/year-in-review';
    import type { YearInReviewResponse } from '$lib/schemas/year-in-review';
    import { openYearInReview } from './open-year-in-review';

    let info = $state<YearInReviewResponse | null>(null);

    onMount(() => {
        if ($page.data?.features?.yearInReview !== true) return;
        if (reviewYearFor(new Date()) === null) return;
        let cancelled = false;
        void getYearInReview()
            .then(({ data }) => {
                if (!cancelled && data?.review) info = data;
            })
            .catch(() => {
                // No button then; the stats page itself does not depend on it.
            });
        return () => {
            cancelled = true;
        };
    });

    function open(): void {
        if (!info?.review) return;
        openYearInReview({
            review: info.review,
            appName: $page.data?.branding?.appName || 'Lumastra',
            dismissed: info.dismissed,
            onClosed: () => {
                // Dismissing inside the popup hides the button there next time.
                void getYearInReview()
                    .then(({ data }) => {
                        if (data?.review) info = data;
                    })
                    .catch(() => {});
            },
        });
    }
</script>

{#if info?.review}
    <button
        type="button"
        class="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-violet-600 to-pink-600 px-4 py-2 text-sm font-semibold text-white shadow hover:opacity-90"
        onclick={open}>
        <Icon src={Sparkles} class="h-5 w-5" aria-hidden="true" />
        {m.year_in_review_open({ year: info.review.year })}
    </button>
{/if}

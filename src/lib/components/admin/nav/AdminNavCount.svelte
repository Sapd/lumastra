<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only

  Pending-request count on the admin "Requests" nav entry. The admin layout only
  supplies a count to a full admin with FEATURE_ARR_ADMIN_TOOLS on, so with no
  count (or zero, or any other page) nothing renders.
-->
<script lang="ts">
    import { page } from '$app/stores';
    import * as m from '$lib/paraglide/messages.js';

    const REQUESTS_PATH = '/admin/requests';

    type Pending = { count: number; truncated: boolean } | null;

    interface Props {
        /** The nav entry's path; only the Requests entry shows a count. */
        path: string;
    }

    let { path }: Props = $props();

    // The layout supplies the count as a plain value (null when not applicable or
    // not answered in time); it is not streamed, because a streamed layout promise
    // turns every admin leaf 404 into HTTP 200. A promise still renders below.
    // Pending and failed states render nothing.
    let pending = $derived(
        ($page.data?.arrPendingRequests ?? null) as Pending | Promise<Pending> | null,
    );

    function labelOf(p: { count: number; truncated: boolean }): string {
        return p.truncated
            ? m.admin_nav_requests_pending_count_more({ count: p.count })
            : m.admin_nav_requests_pending_count({ count: p.count });
    }
</script>

{#if path === REQUESTS_PATH && pending}
    {#await pending then value}
        {#if value && value.count > 0}
            <span class="nav-count" data-testid="admin-nav-requests-count" aria-hidden="true"
                >{value.count}{value.truncated ? '+' : ''}</span>
            <span class="sr-only">, {labelOf(value)}</span>
        {/if}
    {:catch}
        <!-- Rejected: show nothing. -->
    {/await}
{/if}

<style>
    .nav-count {
        margin-left: auto;
        min-width: 1.25rem;
        padding: 0 0.375rem;
        border-radius: 9999px;
        background: var(--color-accent, #6366f1);
        color: #fff;
        font-size: 0.6875rem;
        font-weight: 600;
        line-height: 1.25rem;
        text-align: center;
        flex-shrink: 0;
    }
</style>

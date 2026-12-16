<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<script lang="ts">
    import { onMount } from 'svelte';
    import { SvelteSet } from 'svelte/reactivity';
    import { Icon, ArrowPath } from 'svelte-hero-icons';
    import { AdminPageHeader } from '$lib/components/admin';
    import { adminPageIcons } from '$lib/components/admin/admin-page-icons';
    import { decideArrRequest, getPendingArrRequests } from '$lib/api/admin';
    import {
        ARR_REQUEST_PROBLEM,
        type ArrApproveOptions,
        type ArrPendingRequest,
    } from '$lib/schemas/admin-arr-requests';
    import RequestOptions from './RequestOptions.svelte';
    import { wishLine } from './language-labels';
    import { formatDateTime } from '$lib/utils/time-formatting';
    import { getLocale } from '$lib/paraglide/runtime';
    import { toasts } from '$lib/stores/toast.store';
    import * as m from '$lib/paraglide/messages.js';

    let items = $state<ArrPendingRequest[]>([]);
    let loading = $state(true);
    let loadFailed = $state(false);
    let truncatedPending = $state(false);
    let truncatedFailed = $state(false);
    let failedUnavailable = $state(false);
    /** Bumped to reload an open options panel. */
    let optionsKey = $state(0);
    let titlesIncomplete = $state(false);
    /** Ids with an approve/decline in flight; their buttons stay disabled. */
    const busy = new SvelteSet<number>();
    /** Ids decided on this page. A list answer that predates the decision must not bring them back. */
    const decided = new SvelteSet<number>();
    /** Only the newest list answer counts. */
    let loadSeq = 0;
    /** The request whose options panel is open. */
    let optionsFor = $state<number | null>(null);

    const pending = $derived(items.filter((i) => i.status !== 'failed'));
    const failed = $derived(items.filter((i) => i.status === 'failed'));

    const PENDING_LIMIT = 100;
    const FAILED_LIMIT = 20;

    function titleOf(item: ArrPendingRequest): string {
        return item.title ?? m.admin_requests_untitled({ id: item.id });
    }

    function requestedLine(item: ArrPendingRequest): string {
        const name = item.requestedBy || m.admin_requests_unknown_requester();
        const when = item.requestedAt ? new Date(item.requestedAt) : null;
        if (!when || Number.isNaN(when.getTime())) {
            return m.admin_requests_requested_by_no_date({ name });
        }
        return m.admin_requests_requested_by({
            name,
            date: formatDateTime(item.requestedAt, getLocale()),
        });
    }

    async function load(): Promise<void> {
        const seq = ++loadSeq;
        loading = true;
        const { data, error } = await getPendingArrRequests();
        if (seq !== loadSeq) return;
        loading = false;
        if (error || !data) {
            // Stale rows could be decided already: show the error, not the old list.
            loadFailed = true;
            items = [];
            truncatedPending = false;
            truncatedFailed = false;
            failedUnavailable = false;
            titlesIncomplete = false;
            toasts.error(m.admin_requests_load_failed());
            return;
        }
        loadFailed = false;
        items = data.items.filter((i) => !decided.has(i.id));
        truncatedPending = data.truncatedPending;
        truncatedFailed = data.truncatedFailed;
        failedUnavailable = data.failedUnavailable;
        titlesIncomplete = data.titlesIncomplete;
    }

    function removeRow(id: number): void {
        decided.add(id);
        items = items.filter((i) => i.id !== id);
        if (optionsFor === id) optionsFor = null;
    }

    async function decide(
        item: ArrPendingRequest,
        decision: 'approve' | 'decline' | 'retry',
        options?: ArrApproveOptions,
    ): Promise<void> {
        if (busy.has(item.id)) return;
        busy.add(item.id);
        const result = options
            ? await decideArrRequest(item.id, decision, options)
            : await decideArrRequest(item.id, decision);
        busy.delete(item.id);
        if (!result.error) {
            removeRow(item.id);
            const title = titleOf(item);
            toasts.success(
                decision === 'approve'
                    ? m.admin_requests_approved_toast({ title })
                    : decision === 'retry'
                      ? m.admin_requests_retried_toast({ title })
                      : m.admin_requests_declined_toast({ title }),
            );
            return;
        }
        // Seerr says this request is gone or no longer in the state the action needs: the row does not belong here.
        const missing = result.status === 404 && result.details === ARR_REQUEST_PROBLEM.missing;
        const notPending = result.status === 409 && result.details === ARR_REQUEST_PROBLEM.notPending;
        const notFailed = result.status === 409 && result.details === ARR_REQUEST_PROBLEM.notFailed;
        if (missing || notPending || notFailed) {
            removeRow(item.id);
            toasts.error(notFailed ? m.admin_requests_not_failed() : m.admin_requests_already_decided());
            return;
        }
        // The options were saved on the request, but approving it failed: reload what Seerr holds now.
        if (result.details === ARR_REQUEST_PROBLEM.optionsSaved) {
            toasts.error(m.admin_requests_options_saved());
            optionsKey++;
            return;
        }
        // Seerr no longer offers a chosen server, profile, folder or season: close the panel so it reloads on reopening.
        if (result.status === 422) {
            toasts.error(m.admin_requests_option_not_offered());
            optionsFor = null;
            return;
        }
        // Everything below says nothing about the request, so the row stays.
        if (result.details === ARR_REQUEST_PROBLEM.keyRejected) {
            toasts.error(m.admin_requests_key_rejected());
        } else if (result.status === 401 || result.status === 403 || result.status === 404) {
            // Session ended, role changed, or the tools were switched off.
            toasts.error(m.admin_requests_not_allowed());
        } else {
            toasts.error(m.admin_requests_action_failed());
        }
    }

    onMount(load);
</script>

{#snippet row(item: ArrPendingRequest)}
    <li class="flex flex-wrap items-center gap-4 rounded-lg border border-surface-700 bg-surface-800 p-3">
        {#if item.posterUrl}
            <img
                src={item.posterUrl}
                alt=""
                loading="lazy"
                class="h-24 w-16 shrink-0 rounded object-cover" />
        {:else}
            <div class="h-24 w-16 shrink-0 rounded bg-surface-700"></div>
        {/if}
        <div class="min-w-0 flex-1 space-y-1">
            <p class="truncate font-medium text-white">
                {titleOf(item)}{item.year ? ` (${item.year})` : ''}
            </p>
            <p class="text-sm text-surface-400">
                {item.mediaType === 'movie'
                    ? m.admin_requests_movie()
                    : m.admin_requests_series()}{item.is4k ? ' · 4K' : ''}
            </p>
            {#if item.seasons.length > 0}
                <p class="text-sm text-surface-300">
                    {m.admin_requests_seasons({ seasons: item.seasons.join(', ') })}
                </p>
            {/if}
            <p class="text-sm text-surface-400">{requestedLine(item)}</p>
            {#if wishLine(item.language, item.requestedBy)}
                <p class="text-sm text-surface-300" data-testid="request-language">
                    {wishLine(item.language, item.requestedBy)}
                </p>
            {/if}
        </div>
        <div class="flex gap-2">
            {#if item.status === 'failed'}
                <button
                    type="button"
                    class="rounded-lg bg-primary-600 px-3 py-2 text-sm font-medium text-white hover:bg-primary-500 disabled:opacity-50"
                    disabled={busy.has(item.id)}
                    onclick={() => decide(item, 'retry')}>
                    {m.admin_requests_retry()}
                </button>
            {:else}
                <button
                    type="button"
                    class="rounded-lg bg-primary-600 px-3 py-2 text-sm font-medium text-white hover:bg-primary-500 disabled:opacity-50"
                    disabled={busy.has(item.id)}
                    onclick={() => decide(item, 'approve')}>
                    {m.admin_requests_approve()}
                </button>
                <button
                    type="button"
                    class="rounded-lg border border-surface-600 px-3 py-2 text-sm text-surface-200 hover:text-white disabled:opacity-50"
                    disabled={busy.has(item.id)}
                    aria-expanded={optionsFor === item.id}
                    onclick={() => (optionsFor = optionsFor === item.id ? null : item.id)}>
                    {m.admin_requests_options()}
                </button>
                <button
                    type="button"
                    class="rounded-lg border border-surface-600 px-3 py-2 text-sm text-surface-200 hover:text-white disabled:opacity-50"
                    disabled={busy.has(item.id)}
                    onclick={() => decide(item, 'decline')}>
                    {m.admin_requests_decline()}
                </button>
            {/if}
        </div>
        {#if optionsFor === item.id && item.status !== 'failed'}
            {#key optionsKey}
                <RequestOptions
                    {item}
                    busy={busy.has(item.id)}
                    onapprove={(options) => decide(item, 'approve', options)}
                    oncancel={() => (optionsFor = null)}
                    ongone={() => {
                        removeRow(item.id);
                        toasts.error(m.admin_requests_already_decided());
                    }} />
            {/key}
        {/if}
    </li>
{/snippet}

<svelte:head>
    <title>{m.admin_nav_page_users_requests()} - Admin</title>
</svelte:head>

<div class="space-y-6">
    <AdminPageHeader
        icon={adminPageIcons['/admin/requests']}
        title={m.admin_nav_page_users_requests()}
        description={m.admin_nav_desc_users_requests()} />

    <div class="flex justify-end">
        <button
            type="button"
            class="inline-flex items-center gap-2 rounded-lg border border-surface-600 bg-surface-800 px-3 py-2 text-sm text-surface-200 hover:text-white disabled:opacity-50"
            onclick={load}>
            <Icon src={ArrowPath} class="h-4 w-4" aria-hidden="true" />
            {m.admin_requests_refresh()}
        </button>
    </div>

    {#if loadFailed}
        <div
            role="alert"
            class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-red-200">
            <span>{m.admin_requests_load_failed()}</span>
            <button
                type="button"
                class="rounded-lg border border-red-400/50 px-3 py-1.5 text-sm hover:text-white disabled:opacity-50"
                onclick={load}>
                {m.admin_requests_retry()}
            </button>
        </div>
    {:else if !loading && items.length === 0}
        <p class="text-surface-300">{m.admin_requests_empty()}</p>
    {:else}
        {#if failedUnavailable}
            <p class="text-sm text-amber-300">{m.admin_requests_failed_unavailable()}</p>
        {/if}
        {#if titlesIncomplete}
            <p class="text-sm text-surface-300">{m.admin_requests_titles_incomplete()}</p>
        {/if}
        {#if pending.length > 0 && failed.length > 0}
            <h2 class="text-lg font-medium text-white">{m.admin_requests_pending_heading()}</h2>
        {/if}
        {#if truncatedPending}
            <p class="text-sm text-surface-300">
                {m.admin_requests_truncated({ count: PENDING_LIMIT })}
            </p>
        {/if}
        <ul class="space-y-3" aria-busy={loading}>
            {#each pending as item (item.id)}
                {@render row(item)}
            {/each}
        </ul>
        {#if failed.length > 0}
            <section class="space-y-3" aria-labelledby="requests-failed-heading">
                <div>
                    <h2 id="requests-failed-heading" class="text-lg font-medium text-white">
                        {m.admin_requests_failed_heading()}
                    </h2>
                    <p class="text-sm text-surface-400">{m.admin_requests_failed_hint()}</p>
                    {#if truncatedFailed}
                        <p class="text-sm text-surface-300">
                            {m.admin_requests_truncated({ count: FAILED_LIMIT })}
                        </p>
                    {/if}
                </div>
                <ul class="space-y-3">
                    {#each failed as item (item.id)}
                        {@render row(item)}
                    {/each}
                </ul>
            </section>
        {/if}
    {/if}
</div>

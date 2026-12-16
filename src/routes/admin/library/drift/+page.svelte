<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<script lang="ts">
    import { onMount } from 'svelte';
    import { Icon, ArrowPath } from 'svelte-hero-icons';
    import { AdminPageHeader } from '$lib/components/admin';
    import { adminPageIcons } from '$lib/components/admin/admin-page-icons';
    import { getArrDrift } from '$lib/api/admin';
    import type {
        ArrDriftItem,
        ArrDriftResponse,
        ArrDriftServiceReport,
    } from '$lib/schemas/admin-arr-drift';
    import { formatDateTime } from '$lib/utils/time-formatting';
    import { getLocale } from '$lib/paraglide/runtime';
    import * as m from '$lib/paraglide/messages.js';

    let report = $state<ArrDriftResponse | null>(null);
    let loading = $state(true);
    /** null = no problem; otherwise which message the single alert shows. */
    let problem = $state<'failed' | 'refresh_failed' | 'no_access' | null>(null);
    /** Only the newest answer counts. */
    let loadSeq = 0;
    let controller: AbortController | null = null;

    async function load(refresh = false): Promise<void> {
        const seq = ++loadSeq;
        controller?.abort();
        const mine = new AbortController();
        controller = mine;
        loading = true;
        const { data, error, status } = await getArrDrift({ refresh, signal: mine.signal });
        if (seq !== loadSeq || mine.signal.aborted) return;
        loading = false;
        if (error || !data) {
            if (status === 401 || status === 403 || status === 404) {
                // Session ended, role changed, or the tools were switched off.
                problem = 'no_access';
                report = null;
            } else {
                // A failed refresh keeps the previous report on screen.
                problem = report ? 'refresh_failed' : 'failed';
            }
            return;
        }
        problem = null;
        report = data;
    }

    onMount(() => {
        void load();
        return () => {
            loadSeq++;
            controller?.abort();
        };
    });

    const serviceName = (r: ArrDriftServiceReport) =>
        r.service === 'radarr' ? 'Radarr' : 'Sonarr';

    function lines(r: ArrDriftServiceReport, list: 'a' | 'b', item: ArrDriftItem): string {
        const service = serviceName(r);
        if (r.service === 'radarr') {
            return list === 'a'
                ? m.admin_drift_says({ service })
                : m.admin_drift_says_b_movie({ service });
        }
        const files = String(item.arrEpisodeFiles ?? 0);
        return list === 'a'
            ? m.admin_drift_says_a_series({ service, files })
            : m.admin_drift_says_b_series({
                  service,
                  files,
                  library: String(item.libraryEpisodeFiles ?? 0),
              });
    }

    function heading(r: ArrDriftServiceReport, list: 'a' | 'b'): string {
        const service = serviceName(r);
        if (r.service === 'radarr') {
            return list === 'a'
                ? m.admin_drift_list_a_movies({ service })
                : m.admin_drift_list_b_movies({ service });
        }
        return list === 'a'
            ? m.admin_drift_list_a_series({ service })
            : m.admin_drift_list_b_series({ service });
    }
</script>

<svelte:head>
    <title>{m.admin_nav_page_library_drift()} - Admin</title>
</svelte:head>

{#snippet itemList(r: ArrDriftServiceReport, list: 'a' | 'b')}
    {@const items = list === 'a' ? r.missingInLumastra : r.missingInArr}
    {@const count = list === 'a' ? r.missingInLumastraCount : r.missingInArrCount}
    <section class="space-y-2" data-testid="drift-{r.service}-{list}">
        <h3 class="font-medium text-white">{heading(r, list)} ({count})</h3>
        {#if items.length === 0}
            <p class="text-sm text-surface-400">{m.admin_drift_none()}</p>
        {:else}
            {#if count > items.length}
                <p class="text-sm text-surface-400">
                    {m.admin_drift_shown_of({ shown: items.length, count })}
                </p>
            {/if}
            <ul class="space-y-2">
                {#each items as item (item.arrId)}
                    <li
                        class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-surface-700 bg-surface-800 p-3">
                        <div class="min-w-0">
                            <p class="truncate font-medium text-white">
                                {item.title}{item.year ? ` (${item.year})` : ''}
                            </p>
                            <p class="text-sm text-surface-400">{lines(r, list, item)}</p>
                        </div>
                        {#if item.link}
                            <a
                                href={item.link}
                                target="_blank"
                                rel="noopener noreferrer"
                                class="rounded-lg border border-surface-600 px-3 py-1.5 text-sm text-surface-200 hover:text-white">
                                {m.admin_drift_open_in({ service: serviceName(r) })}
                            </a>
                        {/if}
                    </li>
                {/each}
            </ul>
        {/if}
    </section>
{/snippet}

<div class="space-y-6">
    <AdminPageHeader
        icon={adminPageIcons['/admin/library/drift']}
        title={m.admin_nav_page_library_drift()}
        description={m.admin_nav_desc_library_drift()} />

    <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="max-w-3xl text-sm text-surface-300">{m.admin_drift_intro()}</p>
        <div class="flex items-center gap-3">
            {#if report}
                <span class="text-sm text-surface-400">
                    {m.admin_drift_generated_at({
                        date: formatDateTime(report.generatedAt, getLocale()),
                    })}
                </span>
            {/if}
            <button
                type="button"
                class="inline-flex items-center gap-2 rounded-lg border border-surface-600 bg-surface-800 px-3 py-2 text-sm text-surface-200 hover:text-white disabled:opacity-50"
                disabled={loading}
                onclick={() => load(true)}>
                <Icon src={ArrowPath} class="h-4 w-4" aria-hidden="true" />
                {m.admin_drift_refresh()}
            </button>
        </div>
    </div>

    {#if problem}
        <div
            role="alert"
            class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-red-200">
            <span>
                {problem === 'no_access'
                    ? m.admin_drift_no_access()
                    : problem === 'refresh_failed'
                      ? m.admin_drift_refresh_failed()
                      : m.admin_drift_load_failed()}
            </span>
            {#if problem !== 'no_access'}
                <button
                    type="button"
                    class="rounded-lg border border-red-400/50 px-3 py-1.5 text-sm hover:text-white disabled:opacity-50"
                    disabled={loading}
                    onclick={() => load(true)}>
                    {m.admin_drift_retry()}
                </button>
            {/if}
        </div>
    {/if}

    {#if !report && loading}
        <p role="status" class="text-surface-300">{m.admin_drift_loading()}</p>
    {:else if report}
        {#each [report.radarr, report.sonarr] as r (r.service)}
            <div
                class="space-y-4 rounded-xl border border-surface-700 p-4"
                data-testid="drift-service-{r.service}"
                aria-busy={loading}>
                <div class="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 class="text-lg font-semibold text-white">
                        {r.service === 'radarr'
                            ? m.admin_drift_service_radarr()
                            : m.admin_drift_service_sonarr()}
                    </h2>
                    {#if r.status === 'ok'}
                        <span class="text-sm text-surface-400">
                            {m.admin_drift_total({ count: r.total })}
                        </span>
                    {/if}
                </div>
                {#if r.status === 'unreachable'}
                    <p role="status" class="text-amber-300">
                        {m.admin_drift_unreachable({ service: serviceName(r) })}
                    </p>
                {:else if r.status === 'rejected_key'}
                    <p role="status" class="text-amber-300">
                        {m.admin_drift_rejected_key({ service: serviceName(r) })}
                    </p>
                {:else if r.status === 'library_error'}
                    <p role="status" class="text-amber-300">
                        {m.admin_drift_library_error({ service: serviceName(r) })}
                    </p>
                {:else if r.status === 'not_configured'}
                    <p role="status" class="text-surface-300">
                        {m.admin_drift_not_configured({ service: serviceName(r) })}
                    </p>
                {:else}
                    {#if r.skipped > 0}
                        <p class="text-sm text-surface-400">
                            {m.admin_drift_skipped({ count: r.skipped })}
                        </p>
                    {/if}
                    {@render itemList(r, 'a')}
                    {@render itemList(r, 'b')}
                {/if}
            </div>
        {/each}
    {/if}
</div>

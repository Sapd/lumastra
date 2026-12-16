<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<script lang="ts">
    /**
     * ArrAdminSection - admin-only block of the title modal: "Open in Sonarr /
     * Radarr / Seerr" links and the Sonarr/Radarr state of the title.
     *
     * Renders nothing, and makes no request, unless the layout says the viewer
     * is a full admin with FEATURE_ARR_ADMIN_TOOLS on. That is presentation
     * only: GET /api/admin/arr-title re-checks both on the server.
     */
    import { page } from '$app/stores';
    import * as m from '$lib/paraglide/messages';
    import * as adminApi from '$lib/api/admin';
    import type { ArrTitleResponse } from '$lib/schemas/admin-arr-title';

    interface Props {
        mediaType: 'movie' | 'tv';
        tmdbId: string | number | undefined;
        tvdbId?: string | number | undefined;
    }

    let { mediaType, tmdbId, tvdbId = undefined }: Props = $props();

    const MAX_ID = 2147483647;

    /** Digits only, 1..2147483647: `603abc` and ` 603` are not ids. */
    function parseId(value: string | number | undefined): number | undefined {
        const text = String(value ?? '');
        if (!/^[1-9]\d{0,9}$/.test(text)) return undefined;
        const id = Number(text);
        return id <= MAX_ID ? id : undefined;
    }

    let enabled = $derived(
        $page.data?.arrAdminTools === true && $page.data?.user?.isAdmin === true,
    );
    let tmdb = $derived(parseId(tmdbId));
    let tvdb = $derived(parseId(tvdbId));

    let info = $state<ArrTitleResponse | null>(null);
    let loading = $state(false);
    // The server answered 403/404: the feature is off for this viewer. Do not ask again.
    let refused = $state(false);

    $effect(() => {
        if (!enabled || refused || tmdb === undefined) {
            info = null;
            loading = false;
            return;
        }
        const controller = new AbortController();
        loading = true;
        // The previous answer stays on screen until this one arrives.
        adminApi
            .getArrTitle({ mediaType, tmdb, tvdb }, controller.signal)
            .then((result) => {
                if (controller.signal.aborted) return;
                if (result.status === 403 || result.status === 404) refused = true;
                info = result.data;
            })
            .catch(() => {
                if (!controller.signal.aborted) info = null;
            })
            .finally(() => {
                if (!controller.signal.aborted) loading = false;
            });
        return () => controller.abort();
    });

    let links = $derived.by(() => {
        if (!info) return [];
        const candidates = [
            { key: 'sonarr', href: info.links.sonarr, label: m.modal_arr_open_sonarr() },
            { key: 'radarr', href: info.links.radarr, label: m.modal_arr_open_radarr() },
            { key: 'seerr', href: info.links.seerr, label: m.modal_arr_open_seerr() },
        ];
        const out: Array<{ key: string; href: string; label: string }> = [];
        for (const { key, href, label } of candidates) {
            if (href) out.push({ key, href, label });
        }
        return out;
    });
    let arrState = $derived(info?.status === 'ok' ? info.state : null);
    let serviceName = $derived(info?.service === 'sonarr' ? 'Sonarr' : 'Radarr');
    let unreachable = $derived(info?.status === 'unreachable');
</script>

{#if enabled && info && (links.length > 0 || arrState || unreachable)}
    <section
        class="mt-4 transition-opacity"
        class:opacity-60={loading}
        aria-busy={loading}
        data-testid="arr-admin-section">
        <h3 class="text-sm font-semibold text-surface-200 mb-2">
            {m.modal_arr_admin_heading()}
        </h3>
        {#if links.length > 0}
            <div class="flex flex-wrap gap-2 mb-2">
                {#each links as link (link.key)}
                    <a
                        href={link.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        class="rounded-lg bg-surface-900/50 px-3 py-1.5 text-sm text-surface-300 backdrop-blur-sm transition-colors hover:bg-surface-600/80 hover:text-surface-100">
                        {link.label}
                    </a>
                {/each}
            </div>
        {/if}
        {#if unreachable}
            <p class="text-sm text-surface-400">{m.modal_arr_unreachable({ service: serviceName })}</p>
        {:else if arrState}
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm text-surface-300">
                <dt class="text-surface-400">{m.modal_arr_monitored()}</dt>
                <dd>{arrState.monitored ? m.modal_arr_yes() : m.modal_arr_no()}</dd>
                {#if arrState.qualityProfile}
                    <dt class="text-surface-400">{m.modal_arr_quality_profile()}</dt>
                    <dd>{arrState.qualityProfile}</dd>
                {/if}
                <dt class="text-surface-400">{m.modal_arr_file_present()}</dt>
                <dd>
                    {#if arrState.episodeCount !== null && arrState.episodeFileCount !== null}
                        {m.modal_arr_episodes({
                            count: arrState.episodeFileCount,
                            total: arrState.episodeCount,
                        })}
                    {:else}
                        {arrState.hasFile ? m.modal_arr_yes() : m.modal_arr_no()}
                    {/if}
                </dd>
                {#if arrState.progressPercent !== null}
                    <dd class="col-span-2">
                        {m.modal_arr_progress({ percent: arrState.progressPercent })}
                    </dd>
                {:else if arrState.progressUnavailable}
                    <dd class="col-span-2 text-surface-400">{m.modal_arr_progress_unavailable()}</dd>
                {/if}
            </dl>
        {/if}
    </section>
{/if}

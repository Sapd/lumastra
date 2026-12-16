<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<script lang="ts">
    import { onMount } from 'svelte';
    import { SvelteSet } from 'svelte/reactivity';
    import { getArrRequestOptions } from '$lib/api/admin';
    import { ARR_REQUEST_PROBLEM } from '$lib/schemas/admin-arr-requests';
    import type {
        ArrApproveOptions,
        ArrPendingRequest,
        ArrRequestOptions,
    } from '$lib/schemas/admin-arr-requests';
    import * as m from '$lib/paraglide/messages.js';
    import { languageLabel, profileLabel } from './language-labels';

    interface Props {
        item: ArrPendingRequest;
        busy: boolean;
        /** Called with only the choices that differ from what the request holds ({} = plain approve). */
        onapprove: (options: ArrApproveOptions) => void;
        oncancel: () => void;
        /** Seerr no longer holds this request as pending (decided elsewhere, or gone). */
        ongone: () => void;
    }

    let { item, busy, onapprove, oncancel, ongone }: Props = $props();

    let loading = $state(true);
    let loadFailed = $state(false);
    let data = $state<ArrRequestOptions | null>(null);

    const seasons = new SvelteSet<number>();
    let serverId = $state<number | null>(null);
    let profileId = $state<number | null>(null);
    let rootFolder = $state<string | null>(null);
    /** What the form showed when it opened: the request's values, or the server defaults. */
    let initial = { serverId: null as number | null, profileId: null as number | null, rootFolder: null as string | null };

    /** The profile was chosen by the wished language, not by the request. */
    let preselected = $state(false);

    const server = $derived(data?.servers.find((s) => s.id === serverId) ?? null);
    const folders = $derived.by(() => {
        const list = server?.rootFolders ?? [];
        return rootFolder !== null && !list.includes(rootFolder) ? [rootFolder, ...list] : list;
    });
    /** The request's own server could not be read: placement choices would be guesses. */
    const placementLocked = $derived.by(() => {
        if (data === null || !data.serversIncomplete) return false;
        const own = data.current.serverId;
        return own !== null && !data.servers.some((s) => s.id === own);
    });
    const suggestedIsDual = $derived(
        server?.profiles.find((p) => p.id === server?.suggestedProfileId)?.dualLanguage === true,
    );
    const seasonsMissing = $derived(item.mediaType === 'tv' && seasons.size === 0);

    /** Switch to the profile that targets the wished language, when the server names one. */
    function applySuggestion(): void {
        const suggested = server?.suggestedProfileId ?? null;
        // A server that could not be read: placement choices are guesses, so no preselect.
        preselected = suggested !== null && !placementLocked && !data?.serversIncomplete;
        if (preselected) profileId = suggested;
    }

    function applyServerDefaults(id: number | null, suggest = true): void {
        const next = data?.servers.find((s) => s.id === id);
        serverId = id;
        profileId =
            next?.profiles.find((p) => p.id === next.defaultProfileId)?.id ??
            next?.profiles[0]?.id ??
            null;
        rootFolder = next?.defaultRootFolder ?? next?.rootFolders[0] ?? null;
        preselected = false;
        // Back on the request's own server: its own profile and folder, not the defaults.
        if (suggest && id !== null && id === initial.serverId) {
            profileId = initial.profileId;
            rootFolder = initial.rootFolder;
        }
        if (suggest) applySuggestion();
    }

    onMount(async () => {
        const { data: loaded, error, status, details } = await getArrRequestOptions(item.id);
        loading = false;
        const gone =
            (status === 404 && details === ARR_REQUEST_PROBLEM.missing) ||
            (status === 409 && details === ARR_REQUEST_PROBLEM.notPending);
        if (gone) {
            ongone();
            return;
        }
        if (error || !loaded) {
            loadFailed = true;
            return;
        }
        data = loaded;
        for (const n of loaded.current.seasons) seasons.add(n);
        const start =
            loaded.servers.find((s) => s.id === loaded.current.serverId) ??
            loaded.servers.find((s) => s.isDefault) ??
            loaded.servers[0] ??
            null;
        applyServerDefaults(start?.id ?? null, false);
        // The request's own profile and folder win over the server defaults.
        if (loaded.current.serverId !== null && start?.id === loaded.current.serverId) {
            if (loaded.current.profileId !== null) profileId = loaded.current.profileId;
            if (loaded.current.rootFolder !== null) rootFolder = loaded.current.rootFolder;
        }
        initial = { serverId, profileId, rootFolder };
        applySuggestion();
    });

    function onServerChange(event: Event): void {
        applyServerDefaults(Number((event.currentTarget as HTMLSelectElement).value));
    }

    function toggleSeason(n: number, on: boolean): void {
        if (on) seasons.add(n);
        else seasons.delete(n);
    }

    function submit(): void {
        if (!data) return;
        const chosen: ArrApproveOptions = {};
        const before = new Set(data.current.seasons);
        if (
            item.mediaType === 'tv' &&
            (before.size !== seasons.size || [...seasons].some((n) => !before.has(n)))
        ) {
            chosen.seasons = [...seasons].sort((a, b) => a - b);
        }
        const serverChanged = serverId !== initial.serverId;
        const profileChanged = profileId !== initial.profileId;
        const folderChanged = rootFolder !== initial.rootFolder;
        if (
            !placementLocked &&
            (serverChanged || profileChanged || folderChanged) &&
            serverId !== null &&
            profileId !== null
        ) {
            chosen.serverId = serverId;
            chosen.profileId = profileId;
            // A folder path can be the same text on two servers: always say which one is meant.
            if ((serverChanged || folderChanged) && rootFolder !== null) {
                chosen.rootFolder = rootFolder;
            }
        }
        onapprove(chosen);
    }
</script>

<div class="w-full space-y-3 rounded-lg border border-surface-600 bg-surface-900 p-3" data-testid="request-options">
    <p class="text-sm font-medium text-white">
        {m.admin_requests_options_title({ title: item.title ?? m.admin_requests_untitled({ id: item.id }) })}
    </p>

    {#if loading}
        <p class="text-sm text-surface-300">{m.admin_requests_options_loading()}</p>
    {:else if loadFailed || !data}
        <p role="alert" class="text-sm text-red-300">{m.admin_requests_options_load_failed()}</p>
    {:else}
        {#if item.mediaType === 'tv' && data.seasons.length > 0}
            <fieldset class="space-y-1">
                <legend class="text-sm text-surface-300">{m.admin_requests_option_seasons()}</legend>
                <div class="flex flex-wrap gap-3">
                    {#each data.seasons as season (season.seasonNumber)}
                        <label class="inline-flex items-center gap-1.5 text-sm text-surface-100">
                            <input
                                type="checkbox"
                                checked={seasons.has(season.seasonNumber)}
                                onchange={(e) => toggleSeason(season.seasonNumber, e.currentTarget.checked)} />
                            {season.name ?? season.seasonNumber}
                        </label>
                    {/each}
                </div>
                {#if seasonsMissing}
                    <p class="text-sm text-amber-300">{m.admin_requests_option_no_season()}</p>
                {/if}
            </fieldset>
        {/if}

        {#if data.serversIncomplete}
            <p class="text-sm text-amber-300">{m.admin_requests_option_servers_incomplete()}</p>
        {/if}
        {#if data.servers.length > 0}
            <div class="grid gap-3 sm:grid-cols-3">
                <label class="space-y-1 text-sm text-surface-300">
                    <span>{m.admin_requests_option_server()}</span>
                    <select
                        class="w-full rounded border border-surface-600 bg-surface-800 px-2 py-1.5 text-surface-100"
                        value={serverId}
                        disabled={placementLocked}
                        onchange={onServerChange}>
                        {#each data.servers as s (s.id)}
                            <option value={s.id} selected={s.id === serverId}>{s.name}</option>
                        {/each}
                    </select>
                </label>
                <label class="space-y-1 text-sm text-surface-300">
                    <span>{m.admin_requests_option_profile()}</span>
                    <select
                        class="w-full rounded border border-surface-600 bg-surface-800 px-2 py-1.5 text-surface-100"
                        disabled={placementLocked}
                        value={profileId}
                        onchange={(e) => (profileId = Number(e.currentTarget.value))}>
                        {#each server?.profiles ?? [] as p (p.id)}
                            <option value={p.id} selected={p.id === profileId}>
                                {profileLabel(p)}
                            </option>
                        {/each}
                    </select>
                    {#if preselected && profileId === server?.suggestedProfileId && (data.wishLanguage || suggestedIsDual)}
                        <span class="block text-xs text-surface-400" data-testid="profile-preselected">
                            {#if suggestedIsDual}
                                {m.admin_requests_option_preselected_dual()}
                            {:else if data.wishLanguage}
                                {m.admin_requests_option_preselected({ language: languageLabel(data.wishLanguage) })}
                            {/if}
                        </span>
                    {:else if server?.noProfileForWish && data.wishLanguage && !data.serversIncomplete}
                        <span class="block text-xs text-surface-400" data-testid="profile-no-match">
                            {m.admin_requests_option_no_profile_for({ language: languageLabel(data.wishLanguage) })}
                        </span>
                    {/if}
                </label>
                {#if folders.length > 0}
                    <label class="space-y-1 text-sm text-surface-300">
                        <span>{m.admin_requests_option_folder()}</span>
                        <select
                            class="w-full rounded border border-surface-600 bg-surface-800 px-2 py-1.5 text-surface-100"
                            disabled={placementLocked}
                            value={rootFolder}
                            onchange={(e) => (rootFolder = e.currentTarget.value)}>
                            {#each folders as f (f)}
                                <option value={f} selected={f === rootFolder}>{f}</option>
                            {/each}
                        </select>
                    </label>
                {/if}
            </div>
        {/if}
    {/if}

    <div class="flex flex-wrap gap-2">
        <button
            type="button"
            class="rounded-lg bg-primary-600 px-3 py-2 text-sm font-medium text-white hover:bg-primary-500 disabled:opacity-50"
            disabled={busy || loading || loadFailed || seasonsMissing}
            onclick={submit}>
            {m.admin_requests_option_approve()}
        </button>
        <button
            type="button"
            class="rounded-lg border border-surface-600 px-3 py-2 text-sm text-surface-200 hover:text-white"
            onclick={oncancel}>
            {m.admin_requests_option_cancel()}
        </button>
    </div>
</div>

<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  What the assistant knows about me.

  Shows exactly the text the assistant reads with every question, split per
  section and line, so nothing is hidden from the person it describes. They can
  switch the whole thing off, delete a single line or a whole section, bring
  deleted lines back, or forget everything (optionally with the chat history).
  Every change goes to the server first and the page shows what the server
  answers, so what is on screen is what the assistant will read.
-->

<script lang="ts">
    import { onMount, tick } from 'svelte';
    import SettingsGroup from './SettingsGroup.svelte';
    import Toggle from '$lib/components/ui/Toggle.svelte';
    import * as userApi from '$lib/api/user';
    import * as m from '$lib/paraglide/messages.js';
    import type {
        AssistantKnowledgePatch,
        AssistantKnowledgeResponse,
    } from '$lib/schemas/assistant-knowledge.js';

    const SECTION_TITLES: Record<string, () => string> = {
        narrative: m.settings_assistant_section_narrative,
        profile: m.settings_assistant_section_profile,
        likes: m.settings_assistant_section_likes,
        open_series: m.settings_assistant_section_open_series,
        recently_finished: m.settings_assistant_section_recently_finished,
        music: m.settings_assistant_section_music,
        live_tv: m.settings_assistant_section_live_tv,
        dropped: m.settings_assistant_section_dropped,
        rewatches: m.settings_assistant_section_rewatches,
        movies: m.settings_assistant_section_movies,
        watchlist: m.settings_assistant_section_watchlist,
        favourites: m.settings_assistant_section_favourites,
        muted_series: m.settings_assistant_section_muted_series,
        alerts_on: m.settings_assistant_section_alerts_on,
        hidden_continue: m.settings_assistant_section_hidden_continue,
    };
    const SOURCE_LABELS: Record<string, () => string> = {
        watch_history: m.settings_assistant_source_watch_history,
        ratings: m.settings_assistant_source_ratings,
        lists: m.settings_assistant_source_lists,
        series_follows: m.settings_assistant_source_series_follows,
        preferences: m.settings_assistant_source_preferences,
        devices: m.settings_assistant_source_devices,
        music: m.settings_assistant_source_music,
        live_tv: m.settings_assistant_source_live_tv,
        calendar: m.settings_assistant_source_calendar,
    };
    const sectionTitle = (key: string, fallback: string): string =>
        SECTION_TITLES[key]?.() ?? fallback;

    let data = $state<AssistantKnowledgeResponse | null>(null);
    let loadState = $state<'loading' | 'ready' | 'error'>('loading');
    let busy = $state(false);
    /** Announced to screen readers after every change. */
    let status = $state('');
    let failed = $state(false);

    let confirmOpen = $state(false);
    let alsoHistory = $state(false);
    let confirmPanel = $state<HTMLElement | undefined>();
    let forgetButton = $state<HTMLButtonElement | undefined>();

    async function load(): Promise<void> {
        loadState = 'loading';
        try {
            const { data: payload, error } = await userApi.getAssistantKnowledge();
            if (error || !payload) {
                loadState = 'error';
                return;
            }
            data = payload;
            loadState = 'ready';
        } catch {
            loadState = 'error';
        }
    }

    onMount(() => {
        void load();
    });

    /** Send one change; adopt the server's answer, or say it failed. */
    async function change(patch: AssistantKnowledgePatch, announce: string): Promise<void> {
        if (busy) return;
        busy = true;
        failed = false;
        try {
            const { data: payload, error } = await userApi.updateAssistantKnowledge(patch);
            if (error || !payload) {
                failed = true;
                status = m.settings_assistant_save_error();
                return;
            }
            data = payload;
            status = announce;
        } catch {
            failed = true;
            status = m.settings_assistant_save_error();
        } finally {
            busy = false;
        }
    }

    const toggleEnabled = (): Promise<void> =>
        change(
            { enabled: !data?.enabled },
            data?.enabled ? m.settings_assistant_status_off() : m.settings_assistant_status_on(),
        );

    async function openConfirm(): Promise<void> {
        alsoHistory = false;
        confirmOpen = true;
        await tick();
        confirmPanel?.focus();
    }

    async function closeConfirm(): Promise<void> {
        confirmOpen = false;
        await tick();
        forgetButton?.focus();
    }

    async function forget(): Promise<void> {
        if (busy) return;
        busy = true;
        failed = false;
        const withHistory = alsoHistory;
        try {
            const { error } = await userApi.forgetAssistantKnowledge(withHistory);
            if (error) {
                failed = true;
                status = m.settings_assistant_save_error();
                return;
            }
            confirmOpen = false;
            status = withHistory
                ? m.settings_assistant_status_forgotten_history()
                : m.settings_assistant_status_forgotten();
        } catch {
            failed = true;
            status = m.settings_assistant_save_error();
            return;
        } finally {
            busy = false;
        }
        await load();
    }

    function onConfirmKeydown(event: KeyboardEvent): void {
        if (event.key !== 'Escape') return;
        // Close this panel only, not the whole settings overlay behind it.
        event.preventDefault();
        event.stopPropagation();
        void closeConfirm();
    }
</script>

<div class="space-y-2" aria-busy={loadState === 'loading'}>
    <header class="mb-4">
        <h2 class="text-lg font-semibold">{m.settings_assistant_title()}</h2>
        <p class="text-sm text-surface-400 mt-1">{m.settings_assistant_intro()}</p>
        <p class="text-sm text-surface-400 mt-1">{m.settings_assistant_tools_note()}</p>
    </header>

    <!-- Every change is announced here; the text is the server-confirmed result. -->
    <p class="sr-only" role="status" aria-live="polite">{status}</p>
    {#if failed}
        <p class="text-sm text-error-400 mb-3" role="alert">{m.settings_assistant_save_error()}</p>
    {/if}

    {#if loadState === 'loading'}
        <p class="text-sm text-surface-400">{m.settings_assistant_loading()}</p>
    {:else if loadState === 'error' || !data}
        <div class="space-y-3">
            <p class="text-sm text-error-400" role="alert">{m.settings_assistant_load_error()}</p>
            <button type="button" class="btn variant-ghost-surface" onclick={() => void load()}>
                {m.common_retry()}
            </button>
        </div>
    {:else if !data.featureOn}
        <p class="text-sm text-surface-400">{m.settings_assistant_unavailable()}</p>
    {:else}
        <SettingsGroup>
            <div class="between py-3 px-4 gap-4">
                <div class="min-w-0">
                    <span id="assistant-knowledge-enabled" class="text-sm">
                        {m.settings_assistant_enabled_label()}
                    </span>
                    <p
                        id="assistant-knowledge-enabled-hint"
                        class="text-xs text-surface-400 mt-0.5">
                        {m.settings_assistant_enabled_hint()}
                    </p>
                </div>
                <Toggle
                    labelledby="assistant-knowledge-enabled"
                    describedby="assistant-knowledge-enabled-hint"
                    checked={data.enabled}
                    disabled={busy}
                    onchange={toggleEnabled} />
            </div>
        </SettingsGroup>

        {#if !data.enabled}
            <p class="text-sm text-surface-400 mb-6">{m.settings_assistant_off_notice()}</p>
        {:else if data.sections.length === 0}
            <p class="text-sm text-surface-400 mb-6">{m.settings_assistant_empty()}</p>
        {:else}
            {#each data.sections as section (section.key)}
                {@const title = sectionTitle(section.key, section.title)}
                <SettingsGroup label={title}>
                    {#snippet actions()}
                        <button
                            type="button"
                            class="btn btn-sm variant-ghost-surface"
                            disabled={busy}
                            aria-label={m.settings_assistant_delete_section_label({ title })}
                            onclick={() =>
                                change(
                                    { hideSection: section.key },
                                    m.settings_assistant_status_section_deleted(),
                                )}>
                            {m.settings_assistant_delete_section()}
                        </button>
                    {/snippet}
                    {#if section.key === 'narrative'}
                        <!-- The written note: shown verbatim, deleted as a whole or rewritten. -->
                        <div class="py-3 px-4 space-y-2">
                            <p class="text-xs text-surface-400">
                                {m.settings_assistant_narrative_label()}
                            </p>
                            {#each section.lines as lineItem (lineItem.key)}
                                <p class="text-sm break-words">{lineItem.text}</p>
                            {/each}
                            <button
                                type="button"
                                class="btn btn-sm variant-ghost-surface"
                                disabled={busy}
                                onclick={() =>
                                    change(
                                        { regenerateNarrative: true },
                                        m.settings_assistant_status_narrative_rewrite(),
                                    )}>
                                {m.settings_assistant_narrative_rewrite()}
                            </button>
                        </div>
                    {:else}
                        {#each section.lines as lineItem (lineItem.key)}
                            <div class="between py-2.5 px-4 gap-4">
                                <span class="text-sm min-w-0 break-words">{lineItem.text}</span>
                                <button
                                    type="button"
                                    class="btn btn-sm variant-ghost-surface shrink-0"
                                    disabled={busy}
                                    aria-label={m.settings_assistant_delete_line_label({
                                        text: lineItem.text,
                                    })}
                                    onclick={() =>
                                        change(
                                            { hideItem: lineItem.key },
                                            m.settings_assistant_status_line_deleted(),
                                        )}>
                                    {m.settings_assistant_delete_line()}
                                </button>
                            </div>
                        {/each}
                    {/if}
                </SettingsGroup>
            {/each}
        {/if}

        <div class="flex flex-wrap items-center gap-3 mb-8">
            <button
                type="button"
                class="btn variant-ghost-surface"
                disabled={busy}
                onclick={() =>
                    change({ restoreAll: true }, m.settings_assistant_status_restored())}>
                {m.settings_assistant_restore()}
            </button>
            <button
                type="button"
                class="btn variant-ghost-error"
                bind:this={forgetButton}
                disabled={busy}
                onclick={() => void openConfirm()}>
                {m.settings_assistant_forget()}
            </button>
        </div>

        {#if confirmOpen}
            <div
                bind:this={confirmPanel}
                class="card-glass p-4 mb-8 space-y-3"
                role="alertdialog"
                aria-labelledby="assistant-forget-title"
                aria-describedby="assistant-forget-body"
                tabindex="-1"
                onkeydown={onConfirmKeydown}>
                <h3 id="assistant-forget-title" class="font-semibold">
                    {m.settings_assistant_forget_title()}
                </h3>
                <p id="assistant-forget-body" class="text-sm text-surface-300">
                    {m.settings_assistant_forget_body()}
                </p>
                <label class="flex items-center gap-2 text-sm">
                    <input type="checkbox" bind:checked={alsoHistory} disabled={busy} />
                    {m.settings_assistant_forget_history()}
                </label>
                <div class="flex justify-end gap-2">
                    <button
                        type="button"
                        class="btn variant-ghost-surface"
                        disabled={busy}
                        onclick={() => void closeConfirm()}>
                        {m.dialog_cancel_button()}
                    </button>
                    <button
                        type="button"
                        class="btn variant-filled-error"
                        disabled={busy}
                        onclick={() => void forget()}>
                        {m.settings_assistant_forget_confirm()}
                    </button>
                </div>
            </div>
        {/if}

        {#if data.sources.length > 0}
            <section aria-labelledby="assistant-sources-title" class="mb-8">
                <h3
                    id="assistant-sources-title"
                    class="text-xs font-semibold text-surface-300 uppercase tracking-wide mb-2">
                    {m.settings_assistant_sources_title()}
                </h3>
                <p class="text-sm text-surface-400 mb-2">{m.settings_assistant_sources_intro()}</p>
                <ul class="list-disc pl-5 text-sm text-surface-300 space-y-1">
                    {#each data.sources as source (source)}
                        <li>{SOURCE_LABELS[source]?.() ?? source}</li>
                    {/each}
                </ul>
            </section>
        {/if}
    {/if}
</div>

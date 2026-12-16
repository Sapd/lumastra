<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<script lang="ts">
    import { onMount } from 'svelte';
    import { Icon, ArrowPath } from 'svelte-hero-icons';
    import { AdminPageHeader } from '$lib/components/admin';
    import { adminPageIcons } from '$lib/components/admin/admin-page-icons';
    import { getLanguageReport } from '$lib/api/admin';
    import {
        LANGUAGE_REPORT_DEFAULT_LIMIT as LIMIT,
        type LanguageAxis,
        type LanguageReportKind,
        type LanguageReportResponse,
        type LanguageReportRow,
        type LanguageReportType,
    } from '$lib/schemas/admin-language-report';
    import { appPath } from '$lib/shared/api-urls';
    import { localizedLanguageName } from '$lib/shared/language-codes';
    import { formatDateTime } from '$lib/utils/time-formatting';
    import { getLocale } from '$lib/paraglide/runtime';
    import * as m from '$lib/paraglide/messages.js';

    let report = $state<LanguageReportResponse | null>(null);
    let loading = $state(true);
    /** The state the shown report was built with; set only after a successful load. */
    let kind = $state<LanguageReportKind>('both');
    let type = $state<LanguageReportType>('all');
    let offset = $state(0);
    let problem = $state<'failed' | 'refresh_failed' | 'no_access' | null>(null);
    /** Only the newest answer counts. */
    let loadSeq = 0;
    let controller: AbortController | null = null;

    interface Target {
        kind: LanguageReportKind;
        type: LanguageReportType;
        offset: number;
        refresh?: boolean;
    }

    async function load(target: Target = { kind, type, offset }): Promise<void> {
        const seq = ++loadSeq;
        controller?.abort();
        const mine = new AbortController();
        controller = mine;
        loading = true;
        const { data, error, status } = await getLanguageReport({
            ...target,
            limit: LIMIT,
            signal: mine.signal,
        });
        if (seq !== loadSeq || mine.signal.aborted) return;
        loading = false;
        if (error || !data) {
            if (status === 401 || status === 403 || status === 404) {
                problem = 'no_access';
                report = null;
            } else {
                problem = report ? 'refresh_failed' : 'failed';
            }
            return;
        }
        // The list got shorter (a refresh, a fix): never sit on an empty page past the end.
        if (data.rows.length === 0 && data.total > 0 && target.offset > 0) {
            await load({ ...target, offset: 0 });
            return;
        }
        problem = null;
        report = data;
        kind = target.kind;
        type = target.type;
        offset = target.offset;
    }

    onMount(() => {
        void load();
        return () => {
            loadSeq++;
            controller?.abort();
        };
    });

    const langName = (code: string): string => {
        const name = localizedLanguageName(code, getLocale());
        return name && name !== code ? `${name} (${code})` : code;
    };
    const langList = (codes: string[]): string => codes.map(langName).join(', ');

    function missingText(axis: LanguageAxis): string {
        return axis.missing
            .map((entry) => {
                if (entry.units === null) return langName(entry.language);
                const language = langName(entry.language);
                if (entry.episodes.length === 0) {
                    return m.admin_lang_episodes_part({
                        language,
                        count: entry.units,
                        total: axis.totalUnits,
                    });
                }
                const more = entry.units - entry.episodes.length;
                const episodes =
                    entry.episodes.join(', ') +
                    (more > 0 ? `, ${m.admin_lang_episodes_more({ count: more })}` : '');
                return m.admin_lang_episodes_named({
                    language,
                    count: entry.units,
                    total: axis.totalUnits,
                    episodes,
                });
            })
            .join(', ');
    }

    const reasonText = (axis: LanguageAxis): string =>
        axis.uncheckedReasons
            .map((r) =>
                r === 'unprobed'
                    ? m.admin_lang_reason_unprobed()
                    : r === 'untagged'
                      ? m.admin_lang_reason_untagged()
                      : m.admin_lang_reason_no_audio_stream(),
            )
            .join(', ');

    const mediaHref = (row: LanguageReportRow, files = false) =>
        appPath(`/admin/library/media/${row.titleId}${files ? '?tab=files' : ''}`);
    const serviceName = (service: 'radarr' | 'sonarr') =>
        service === 'radarr' ? 'Radarr' : 'Sonarr';
    const isHttpUrl = (url: string) => /^https?:\/\//.test(url);
    const linkClass =
        'rounded-lg border border-surface-600 px-3 py-1.5 text-sm text-surface-200 hover:text-white';
    const selectClass =
        'block rounded-lg border border-surface-600 bg-surface-800 px-3 py-2 text-surface-100';
</script>

<svelte:head>
    <title>{m.admin_nav_page_library_languages()} - Admin</title>
</svelte:head>

{#snippet axisLines(axis: LanguageAxis | null, which: 'audio' | 'subtitles')}
    {#if axis}
        {#if axis.status === 'missing'}
            <p class="text-sm text-amber-300" data-testid="lang-{which}-missing">
                {which === 'audio'
                    ? m.admin_lang_audio_missing({ languages: missingText(axis) })
                    : m.admin_lang_subtitles_missing({ languages: missingText(axis) })}
            </p>
        {/if}
        {#if axis.uncheckedUnits > 0}
            <p class="text-sm text-surface-400" data-testid="lang-{which}-unchecked">
                {which === 'audio'
                    ? m.admin_lang_audio_not_checked()
                    : m.admin_lang_subtitles_not_checked()}
                · {m.admin_lang_units_not_checked({ count: axis.uncheckedUnits })}
                {#if axis.uncheckedReasons.length > 0}({reasonText(axis)}){/if}
            </p>
        {/if}
        {#if which === 'audio' && axis.originalUnknown}
            <p class="text-xs text-surface-400" data-testid="lang-original-unknown-row">
                {m.admin_lang_original_unknown()}
            </p>
        {/if}
        {#if axis.wanted.length > 0}
            <p class="text-xs text-surface-400">
                {which === 'audio'
                    ? m.admin_lang_wanted_audio({ languages: langList(axis.wanted) })
                    : m.admin_lang_wanted_subtitles({ languages: langList(axis.wanted) })}
                · {axis.fromWish ? m.admin_lang_source_wish() : m.admin_lang_source_default()}
            </p>
        {/if}
    {/if}
{/snippet}

<div class="space-y-6">
    <AdminPageHeader
        icon={adminPageIcons['/admin/library/languages']}
        title={m.admin_nav_page_library_languages()}
        description={m.admin_nav_desc_library_languages()} />

    <p class="max-w-3xl text-sm text-surface-300">{m.admin_lang_intro()}</p>

    <div class="flex flex-wrap items-end justify-between gap-3">
        <div class="flex flex-wrap items-end gap-3">
            <label class="space-y-1 text-sm text-surface-300">
                <span>{m.admin_lang_filter_kind()}</span>
                <select
                    class={selectClass}
                    value={kind}
                    onchange={(e) => {
                        const target = e.currentTarget;
                        void load({
                            kind: target.value as LanguageReportKind,
                            type,
                            offset: 0,
                        }).then(() => (target.value = kind));
                    }}>
                    <option value="both">{m.admin_lang_kind_both()}</option>
                    <option value="audio">{m.admin_lang_kind_audio()}</option>
                    <option value="subtitles">{m.admin_lang_kind_subtitles()}</option>
                    <option value="unchecked">{m.admin_lang_kind_unchecked()}</option>
                </select>
            </label>
            <label class="space-y-1 text-sm text-surface-300">
                <span>{m.admin_lang_filter_type()}</span>
                <select
                    class={selectClass}
                    value={type}
                    onchange={(e) => {
                        const target = e.currentTarget;
                        void load({
                            kind,
                            type: target.value as LanguageReportType,
                            offset: 0,
                        }).then(() => (target.value = type));
                    }}>
                    <option value="all">{m.admin_lang_type_all()}</option>
                    <option value="movie">{m.admin_lang_type_movie()}</option>
                    <option value="tv">{m.admin_lang_type_tv()}</option>
                </select>
            </label>
        </div>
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
                onclick={() => load({ kind, type, offset, refresh: true })}>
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
                    onclick={() => load({ kind, type, offset, refresh: true })}>
                    {m.admin_drift_retry()}
                </button>
            {/if}
        </div>
    {/if}

    {#if !report && loading}
        <p role="status" class="text-surface-300">{m.admin_drift_loading()}</p>
    {:else if report}
        <section
            class="space-y-3 transition-opacity {loading ? 'opacity-60' : ''}"
            aria-busy={loading}
            data-testid="lang-report">
            {#if report.titlesNotCheckedYet > 0}
                <p class="text-sm text-surface-400">
                    {m.admin_lang_titles_not_checked({
                        count: report.titlesNotCheckedYet,
                        total: report.titlesChecked,
                    })}
                </p>
            {/if}
            {#if report.titlesOriginalUnknown > 0}
                <p class="text-sm text-surface-400" data-testid="lang-original-unknown">
                    {m.admin_lang_titles_original_unknown({ count: report.titlesOriginalUnknown })}
                </p>
            {/if}
            {#if report.rows.length === 0}
                <p class="text-sm text-surface-400">{m.admin_lang_none()}</p>
            {:else}
                {#if report.total > report.rows.length}
                    <p class="text-sm text-surface-400">
                        {m.admin_drift_shown_of({
                            shown: report.rows.length,
                            count: report.total,
                        })}
                    </p>
                {/if}
                <ul class="space-y-2">
                    {#each report.rows as row (row.titleId)}
                        <li
                            class="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-surface-700 bg-surface-800 p-3"
                            data-testid="lang-row">
                            <div class="min-w-0 space-y-1">
                                <p class="truncate font-medium text-white">
                                    {row.title}{row.year ? ` (${row.year})` : ''}
                                    <span class="ml-2 text-xs font-normal text-surface-400">
                                        {row.mediaType === 'movie'
                                            ? m.admin_lang_type_badge_movie()
                                            : m.admin_lang_type_badge_tv()}
                                    </span>
                                </p>
                                {#if row.missingPreferred}
                                    <p class="text-xs font-medium text-amber-300">
                                        {m.admin_lang_preferred_missing()}
                                    </p>
                                {/if}
                                {@render axisLines(row.audio, 'audio')}
                                {@render axisLines(row.subtitles, 'subtitles')}
                            </div>
                            <div class="flex flex-wrap gap-2">
                                {#if row.serviceLink && isHttpUrl(row.serviceLink.url)}
                                    <a
                                        href={row.serviceLink.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class={linkClass}>
                                        {m.admin_drift_open_in({
                                            service: serviceName(row.serviceLink.service),
                                        })}
                                    </a>
                                {/if}
                                <a href={mediaHref(row)} class={linkClass}>
                                    {m.admin_lang_open_title()}
                                </a>
                                {#if row.subtitles?.status === 'missing'}
                                    <a href={mediaHref(row, true)} class={linkClass}>
                                        {m.admin_lang_search_subtitles()}
                                    </a>
                                {/if}
                            </div>
                        </li>
                    {/each}
                </ul>
            {/if}
            {#if report.total > LIMIT || offset > 0}
                <div class="flex items-center gap-3">
                    <button
                        type="button"
                        class="rounded-lg border border-surface-600 px-3 py-1.5 text-sm text-surface-200 hover:text-white disabled:opacity-50"
                        disabled={loading || offset === 0}
                        onclick={() => load({ kind, type, offset: Math.max(0, offset - LIMIT) })}>
                        {m.admin_lang_previous()}
                    </button>
                    <button
                        type="button"
                        class="rounded-lg border border-surface-600 px-3 py-1.5 text-sm text-surface-200 hover:text-white disabled:opacity-50"
                        disabled={loading || offset + LIMIT >= report.total}
                        onclick={() => load({ kind, type, offset: offset + LIMIT })}>
                        {m.admin_lang_next()}
                    </button>
                </div>
            {/if}
        </section>
    {/if}
</div>

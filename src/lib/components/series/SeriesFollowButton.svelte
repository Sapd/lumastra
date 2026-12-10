<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
    SeriesFollowButton.svelte

    Follow / Not interested menu button for a series (series detail modal).
    Fetches the caller's own choice itself (per user, never cached) and sets it
    through PUT /me/series-preferences/{id}.

    Looks: Follow (outline bell), Following (solid bell), Not interested (slashed bell).
    The look differs by icon and label, not by color alone. While a request is in flight the
    trigger is disabled; on an error the label rolls back and an error toast shows.
-->
<script lang="ts">
    import { untrack } from 'svelte';
    import { Icon, Bell, BellSlash } from 'svelte-hero-icons';
    import ActionPopover from '$lib/components/modal/ActionPopover.svelte';
    import {
        getSeriesPreference,
        setSeriesPreference,
        type SeriesChoice,
        type SeriesPreference,
    } from '$lib/api/notifications.js';
    import { notificationInbox } from '$lib/stores/notification-inbox.js';
    import { toasts } from '$lib/stores/toast.store';
    import * as m from '$lib/paraglide/messages';

    interface Props {
        /** Catalog UUID of the series. */
        seriesId: string;
        title: string;
    }

    let { seriesId, title }: Props = $props();

    /** The Undo toast stays up at least this long (accessibility: >= 10 s). */
    const UNDO_TOAST_MS = 10_000;

    let pref = $state<SeriesPreference | null>(null);
    let busy = $state(false);

    async function load(id: string): Promise<void> {
        try {
            const res = await getSeriesPreference(id);
            // Ignore a late answer for a series the button no longer shows.
            if (id === seriesId && res.data) pref = res.data;
        } catch {
            // Unreadable answer: the button stays hidden rather than guessing a state.
        }
    }

    $effect(() => {
        const id = seriesId;
        untrack(() => {
            pref = null;
            void load(id);
        });
    });

    const look = $derived<'follow' | 'following' | 'muted'>(
        pref?.effective === 'muted'
            ? 'muted'
            : pref?.effective === 'following' || pref?.effective === 'auto_following'
              ? 'following'
              : 'follow',
    );
    const label = $derived(
        look === 'muted'
            ? m.series_follow_not_interested()
            : look === 'following'
              ? m.series_follow_following()
              : m.series_follow_follow(),
    );
    const reasonLine = $derived(
        pref?.effective !== 'auto_following'
            ? null
            : pref.reason === 'watchlist'
              ? m.series_follow_reason_watchlist()
              : m.series_follow_reason_watched({ count: pref.watchedEpisodeCount }),
    );

    /**
     * Optimistic write for series `id`. When `id` is no longer the visible series (a toast action
     * outliving a prop change) the PUT still goes to `id`, but the visible state is left alone.
     * Returns the server state, or null after rolling back on an error.
     */
    async function write(id: string, choice: SeriesChoice): Promise<SeriesPreference | null> {
        if (id !== seriesId) {
            const res = await setSeriesPreference(id, choice).catch(() => null);
            if (!res?.data) toasts.error(m.error_generic(), { ariaLive: 'polite' });
            return res?.data ?? null;
        }
        const before = pref;
        if (!before || busy) return null;
        busy = true;
        pref = {
            ...before,
            choice,
            effective:
                choice === 'muted' ? 'muted' : choice === 'following' ? 'following' : 'neutral',
            reason: choice === 'following' ? 'explicit' : 'none',
        };
        try {
            const res = await setSeriesPreference(id, choice).catch(() => null);
            if (id !== seriesId) return null;
            if (!res?.data) {
                pref = before;
                toasts.error(m.error_generic(), { ariaLive: 'polite' });
                return null;
            }
            pref = res.data;
            return res.data;
        } finally {
            busy = false;
        }
    }

    async function choose(choice: SeriesChoice): Promise<void> {
        const id = seriesId;
        const previous = pref?.choice ?? 'none';
        const next = await write(id, choice);
        if (!next) return;
        const undo = { label: m.series_follow_undo(), onClick: () => void write(id, previous) };
        if (choice === 'muted') {
            // The server marked this series' unread new-episode rows read: refresh the badge.
            void notificationInbox.loadInitial();
            toasts.success(m.series_follow_muted_toast({ title }), {
                timeout: UNDO_TOAST_MS,
                ariaLive: 'polite',
                action: undo,
            });
        } else if (choice === 'none' && next.effective === 'auto_following') {
            toasts.info(m.series_follow_still_auto({ count: next.watchedEpisodeCount }), {
                timeout: UNDO_TOAST_MS,
                ariaLive: 'polite',
                action: {
                    label: m.series_follow_not_interested(),
                    onClick: () => void write(id, 'muted'),
                },
            });
        }
    }

    const itemClass =
        'w-full px-3 py-2 text-left hover:bg-surface-700 flex items-center gap-2 text-sm text-surface-100';
</script>

{#if pref}
    <div class="flex flex-col items-start gap-1">
        <ActionPopover
            ariaLabel={m.series_follow_options({ state: label })}
            haspopup="menu"
            disabled={busy}
            triggerClass="btn variant-ghost-surface flex items-center gap-2"
            panelClass="min-w-48 bg-surface-800 border border-surface-600 rounded-lg shadow-xl py-1">
            {#snippet trigger()}
                <Icon
                    src={look === 'muted' ? BellSlash : Bell}
                    solid={look === 'following'}
                    class="w-5 h-5"
                    aria-hidden="true" />
                <span class="hidden sm:inline">{label}</span>
            {/snippet}
            {#snippet content({ close })}
                {#if pref && pref.effective !== 'following' && pref.effective !== 'auto_following'}
                    <button
                        type="button"
                        role="menuitem"
                        class={itemClass}
                        onclick={() => {
                            close();
                            void choose('following');
                        }}>
                        <Icon src={Bell} class="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>{m.series_follow_follow()}</span>
                    </button>
                {/if}
                {#if pref && pref.effective !== 'muted'}
                    <button
                        type="button"
                        role="menuitem"
                        class={itemClass}
                        onclick={() => {
                            close();
                            void choose('muted');
                        }}>
                        <Icon src={BellSlash} class="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>{m.series_follow_not_interested()}</span>
                    </button>
                {/if}
                {#if pref && pref.choice !== 'none'}
                    <button
                        type="button"
                        role="menuitem"
                        class={itemClass}
                        onclick={() => {
                            close();
                            void choose('none');
                        }}>
                        <span class="w-4 shrink-0"></span>
                        <span>{m.series_follow_clear()}</span>
                    </button>
                {/if}
            {/snippet}
        </ActionPopover>
        {#if reasonLine}
            <!-- Phones: the trigger is icon-only, so the line would overflow the narrow action bar.
                 Its aria-label already carries the state; the reason shows from sm up. -->
            <p
                class="hidden sm:block text-xs text-surface-400"
                data-testid="series-follow-reason"
                title={reasonLine}>
                {reasonLine}
            </p>
        {/if}
    </div>
{/if}

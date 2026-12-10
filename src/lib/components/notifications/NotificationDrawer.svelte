<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  The durable notification inbox drawer — `docs/architecture/user-events.md`,
  "Build — the in-app inbox". Reads `$lib/stores/notification-inbox.ts`
  directly (a singleton store; no prop-drilling needed) rather than threading
  items down from NotificationBell the way the admin
  attention/NotificationDrawer.svelte does from adminStatus — that one is fed
  by a single polled snapshot shared with two OTHER admin surfaces (Home,
  Health), which is why it takes everything as props. This inbox has no
  sibling surface, so importing the store here is the simpler equivalent, not
  a departure from the pattern.

  Mechanics deliberately mirror admin/attention/NotificationDrawer.svelte:
  backdrop + panel pair on the same Z.MODAL / Z.MODAL+1 tier, body/html
  scroll-lock while open, `trapFocus` for focus containment, Escape closes,
  aria-modal dialog with an aria-label, and focus returns to the bell on
  close (handled by trapFocus itself, same as admin's).

  UX call, not an oversight: opening the drawer does NOT auto-mark everything
  read. The task brief allowed either "mark-read on open" or "mark-read per
  row"; auto-marking everything the instant the drawer opens (before the user
  has actually looked at a row) would clear the badge on a glance, which is
  the same complaint the admin attention system's explicit ack model exists
  to avoid. Per-row is the one consistent with that precedent, so read state
  only changes via a row click-through, its own "mark read" icon, or
  "mark all read" below.
-->

<script lang="ts">
    import { browser } from '$app/environment';
    import { fly, fade } from 'svelte/transition';
    import { flip } from 'svelte/animate';
    import { SvelteSet } from 'svelte/reactivity';
    import { Icon, CheckCircle, Bell, BellSlash, ChevronRight } from 'svelte-hero-icons';
    import { trapFocus } from '$lib/utils/focus-trap';
    import { Z } from '$lib/utils/z-index';
    import * as m from '$lib/paraglide/messages.js';
    import { notificationInbox } from '$lib/stores/notification-inbox.js';
    import NotificationRow from './NotificationRow.svelte';
    import {
        getSeriesPreference,
        listSeriesPreferences,
        setSeriesPreference,
    } from '$lib/api/notifications.js';
    import type { SeriesChoice } from '$lib/api/notifications.js';
    import { toasts } from '$lib/stores/toast.store';

    interface Props {
        open: boolean;
        onclose: () => void;
    }

    let { open, onclose }: Props = $props();

    // Scroll lock + scrollbar compensation while open — same rationale and
    // implementation as admin/attention/NotificationDrawer.svelte: without
    // locking BOTH <body> and <html>, mobile's root scrolling element
    // (<html>) still scrolls behind the fixed drawer.
    let originalOverflow = '';
    let originalHtmlOverflow = '';
    let originalPaddingRight = '';
    $effect(() => {
        if (!browser) return;
        if (open) {
            originalOverflow = document.body.style.overflow;
            originalHtmlOverflow = document.documentElement.style.overflow;
            originalPaddingRight = document.body.style.paddingRight;

            const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

            document.body.style.overflow = 'hidden';
            document.documentElement.style.overflow = 'hidden';
            if (scrollbarWidth > 0) {
                document.body.style.paddingRight = `${scrollbarWidth}px`;
            }
        } else {
            document.body.style.overflow = originalOverflow;
            document.documentElement.style.overflow = originalHtmlOverflow;
            document.body.style.paddingRight = originalPaddingRight;
        }
    });

    // Rows go to NotificationRow as they came off the wire: the server already
    // rendered `display` and resolved `link`, so there is nothing to map.
    const items = $derived($notificationInbox.items);
    // Rendered in its own block ABOVE the scrolling list, not merged into it.
    // The server guarantees the two are disjoint (a pinned row is excluded from
    // `items` for as long as the pin holds), so this needs no de-duplication —
    // and it must not scroll away with the list, which is the whole point of a
    // pin. Same "section above the list" shape the followed-series block below
    // already uses.
    const pinned = $derived($notificationInbox.pinned);
    const unreadCount = $derived($notificationInbox.unreadCount);
    const loading = $derived($notificationInbox.loading);
    const error = $derived($notificationInbox.error);
    const hasMore = $derived($notificationInbox.hasMore);
    // First load with nothing yet known — distinguishes "loading" from "empty".
    const showSkeleton = $derived(loading && items.length === 0 && !error);
    interface SeriesListEntry {
        id: string;
        /** Empty when the series no longer exists; rendered as "Unavailable series". */
        title: string;
    }
    let followedSeries = $state<SeriesListEntry[]>([]);
    let followedSeriesLoading = $state(false);
    let mutedSeries = $state<SeriesListEntry[]>([]);
    let mutedSeriesLoading = $state(false);
    // Both lists sit under the notifications, collapsed: they manage old choices, while a
    // fresh mute already offers Undo in its toast.
    let followedOpen = $state(false);
    let mutedOpen = $state(false);

    /** The Undo / "Not interested" toast actions stay up at least this long (accessibility). */
    const UNDO_TOAST_MS = 10_000;

    $effect(() => {
        if (!open) return;
        void loadFollowedSeries();
        void loadMutedSeries();
    });

    async function loadSeriesList(choice: 'following' | 'muted'): Promise<SeriesListEntry[]> {
        const entries: SeriesListEntry[] = [];
        let cursor: string | undefined;
        while (true) {
            const { data } = await listSeriesPreferences(choice, cursor);
            if (!data) break;
            entries.push(...data.items.map((i) => ({ id: i.seriesId, title: i.title })));
            if (!data.page.nextCursor) break;
            cursor = data.page.nextCursor;
        }
        return entries;
    }

    async function loadFollowedSeries(): Promise<void> {
        followedSeriesLoading = true;
        try {
            followedSeries = await loadSeriesList('following');
        } finally {
            followedSeriesLoading = false;
        }
    }

    async function loadMutedSeries(): Promise<void> {
        mutedSeriesLoading = true;
        try {
            mutedSeries = await loadSeriesList('muted');
        } finally {
            mutedSeriesLoading = false;
        }
    }

    /** Series ids with a request in flight: a second action on the same series is ignored. */
    const pending = new SvelteSet<string>();

    async function guarded(id: string, run: () => Promise<void>): Promise<void> {
        if (pending.has(id)) return;
        pending.add(id);
        try {
            await run();
        } finally {
            pending.delete(id);
        }
    }

    /** One PUT; null (after an error toast) when it failed. A 404 means the series is gone. */
    async function write(id: string, choice: SeriesChoice) {
        const res = await setSeriesPreference(id, choice).catch(() => null);
        if (!res?.data) {
            toasts.error(res?.status === 404 ? m.series_follow_unavailable() : m.error_generic(), {
                ariaLive: 'polite',
            });
            return null;
        }
        return res.data;
    }

    async function restore(id: string, choice: SeriesChoice): Promise<void> {
        await guarded(id, async () => {
            if (await write(id, choice)) {
                void loadFollowedSeries();
                void loadMutedSeries();
            }
        });
    }

    /** "Not interested" from the still-following message. */
    async function muteSeries(id: string, title: string): Promise<void> {
        await guarded(id, async () => {
            if (!(await write(id, 'muted'))) return;
            void loadMutedSeries();
            toasts.success(m.series_follow_muted_toast({ title }), {
                timeout: UNDO_TOAST_MS,
                ariaLive: 'polite',
                action: { label: m.series_follow_undo(), onClick: () => void restore(id, 'none') },
            });
        });
    }

    async function unfollowSeries(id: string, title: string): Promise<void> {
        await guarded(id, async () => {
            const next = await write(id, 'none');
            if (!next) return;
            followedSeries = followedSeries.filter((series) => series.id !== id);
            if (next.effective === 'auto_following') {
                toasts.info(m.series_follow_still_auto({ count: next.watchedEpisodeCount }), {
                    timeout: UNDO_TOAST_MS,
                    ariaLive: 'polite',
                    action: {
                        label: m.series_follow_not_interested(),
                        onClick: () => void muteSeries(id, title),
                    },
                });
            }
        });
    }

    /** "Stop for this series" on a notification row. */
    async function stopSeries(id: string): Promise<void> {
        await guarded(id, async () => {
            // Restore what the user had: an explicit follow comes back as one, anything else as none.
            const previous: SeriesChoice =
                (await getSeriesPreference(id).catch(() => null))?.data?.choice ?? 'none';
            // The row headline ("New: ...") is not a series title; the stored payload's
            // `seriesTitle` is. Without either, the toast carries no title.
            const row = items.concat(pinned).find((i) => i.link?.mediaId === id);
            const payloadTitle = row?.payload?.seriesTitle;
            const title =
                followedSeries.find((s) => s.id === id)?.title ||
                (typeof payloadTitle === 'string' ? payloadTitle : '');
            if (!(await write(id, 'muted'))) return;
            // The server marked that series' unread new-episode rows read; pick that up.
            void notificationInbox.loadInitial();
            void loadFollowedSeries();
            void loadMutedSeries();
            toasts.success(
                title ? m.series_follow_muted_toast({ title }) : m.series_follow_not_interested(),
                {
                    timeout: UNDO_TOAST_MS,
                    ariaLive: 'polite',
                    action: {
                        label: m.series_follow_undo(),
                        onClick: () => void restore(id, previous),
                    },
                },
            );
        });
    }

    async function undoMuted(id: string): Promise<void> {
        await guarded(id, async () => {
            const res = await write(id, 'none');
            if (!res) return;
            mutedSeries = mutedSeries.filter((series) => series.id !== id);
            // An inferred follow can come back; the Following list only shows explicit ones.
            void loadFollowedSeries();
        });
    }

    function handleDrawerKeydown(e: KeyboardEvent): void {
        if (e.key === 'Escape') {
            e.stopPropagation();
            onclose();
        }
    }

    function markRead(id: string): void {
        void notificationInbox.markRead(id);
    }

    function remove(id: string): void {
        void notificationInbox.remove(id);
    }

    function markAllRead(): void {
        void notificationInbox.markAllRead();
    }

    // Clearing deletes rows for good, so it takes a second click on an inline
    // confirm strip rather than firing straight away. Reset whenever the
    // drawer closes (so it never reopens half-armed) or the list empties some
    // other way (so it never asks to delete nothing).
    let confirmingClear = $state(false);
    $effect(() => {
        if (!open || items.length === 0) confirmingClear = false;
    });

    function clearAll(): void {
        confirmingClear = false;
        void notificationInbox.clearAll();
    }

    function loadMore(): void {
        void notificationInbox.loadMore();
    }
</script>

{#if open}
    <!-- Backdrop — Z.MODAL, same tier as admin's attention drawer, so it sits
         above the fixed navbar (Z.NAVBAR=500). -->
    <div
        class="fixed inset-0 bg-black/50"
        style="z-index: {Z.MODAL}"
        onclick={onclose}
        role="presentation"
        tabindex="-1"
        transition:fade={{ duration: 150 }}>
    </div>

    <!-- Drawer -->
    <div
        class="fixed right-0 top-0 bottom-0 flex w-[380px] max-w-[calc(100vw-1rem)] flex-col overflow-x-hidden border-l border-surface-700 bg-surface-800"
        style="z-index: {Z.MODAL + 1}"
        transition:fly={{ x: 380, duration: 200 }}
        role="dialog"
        aria-modal="true"
        aria-label={m.notifications_drawer_title()}
        tabindex="-1"
        use:trapFocus
        onkeydown={handleDrawerKeydown}>
        <!-- Header -->
        <div class="flex items-center justify-between border-b border-surface-700 p-4">
            <h2 class="text-base font-semibold text-white">{m.notifications_drawer_title()}</h2>
            <div class="flex shrink-0 items-center gap-1">
                {#if unreadCount > 0}
                    <button
                        type="button"
                        class="rounded px-2 py-1 text-xs text-primary-400 hover:text-primary-300 hover:underline"
                        onclick={markAllRead}>
                        {m.notifications_mark_all_read()}
                    </button>
                {/if}
                {#if items.length > 0 && !confirmingClear}
                    <button
                        type="button"
                        class="rounded px-2 py-1 text-xs text-surface-400 hover:text-surface-200 hover:underline"
                        onclick={() => (confirmingClear = true)}>
                        {m.notifications_clear_all()}
                    </button>
                {/if}
                <button
                    class="p-1 text-surface-400 hover:text-white"
                    onclick={onclose}
                    data-autofocus
                    aria-label={m.btn_close()}
                    title={m.btn_close()}>
                    ✕
                </button>
            </div>
        </div>

        {#if confirmingClear}
            <div
                class="flex items-center justify-between gap-2 border-b border-surface-700 bg-surface-900/60 px-4 py-2"
                role="alert">
                <span class="text-xs text-surface-200">{m.notifications_clear_all_confirm()}</span>
                <div class="flex shrink-0 items-center gap-1">
                    <button
                        type="button"
                        class="rounded px-2 py-1 text-xs text-surface-400 hover:text-surface-200"
                        onclick={() => (confirmingClear = false)}>
                        {m.btn_cancel()}
                    </button>
                    <button
                        type="button"
                        class="rounded bg-red-600/80 px-2 py-1 text-xs text-white hover:bg-red-600"
                        onclick={clearAll}>
                        {m.notifications_clear_all_confirm_button()}
                    </button>
                </div>
            </div>
        {/if}

        <!-- Scrollable content -->
        <div class="flex-1 space-y-1 overflow-y-auto overflow-x-hidden p-3">
            {#if pinned.length > 0}
                <!-- Outside the skeleton/error/empty branch below on purpose: a
                     pinned announcement that has already loaded must keep
                     rendering while a later page or a failed refetch resolves.
                     It is also why the empty state checks BOTH lists — an inbox
                     holding only a pinned announcement is not "all clear". -->
                <section
                    class="mb-3 space-y-1 rounded border border-primary-700/40 bg-primary-950/20 p-2 pt-1.5"
                    aria-label={m.notifications_pinned_section()}>
                    <h3 class="px-1 text-xs font-semibold text-primary-300">
                        {m.notifications_pinned_section()}
                    </h3>
                    {#each pinned as item (item.id)}
                        <NotificationRow
                            {item}
                            onMarkRead={markRead}
                            onRemove={remove}
                            onNavigate={onclose}
                            onStopSeries={stopSeries}
                            stopDisabled={pending.has(item.link?.mediaId ?? '')} />
                    {/each}
                </section>
            {/if}
            {#if showSkeleton}
                <div class="space-y-2" aria-hidden="true">
                    <div class="h-12 animate-pulse rounded bg-surface-700/60"></div>
                    <div class="h-12 animate-pulse rounded bg-surface-700/60"></div>
                    <div class="h-12 animate-pulse rounded bg-surface-700/60"></div>
                </div>
                <p class="sr-only" role="status">{m.notifications_loading()}</p>
            {:else if error && items.length === 0}
                <!-- Distinguishable from the empty state: an outline bell, not the
                     green checkmark "all clear" uses — a fetch failure should never
                     read as "you have no notifications". -->
                <div class="flex flex-col items-center gap-2 px-4 py-10 text-center">
                    <Icon src={Bell} class="h-8 w-8 text-surface-600" />
                    <p class="text-sm text-surface-400">{m.notifications_error()}</p>
                </div>
            {:else if items.length === 0 && pinned.length === 0}
                <div class="flex flex-col items-center gap-2 px-4 py-10 text-center">
                    <Icon src={CheckCircle} class="h-8 w-8 text-green-600/70" />
                    <p class="text-sm text-surface-300">{m.notifications_empty_title()}</p>
                    <p class="text-xs text-surface-500">{m.notifications_empty_description()}</p>
                </div>
            {:else}
                {#each items as item (item.id)}
                    <div animate:flip={{ duration: 150 }}>
                        <NotificationRow
                            {item}
                            onMarkRead={markRead}
                            onRemove={remove}
                            onNavigate={onclose}
                            onStopSeries={stopSeries}
                            stopDisabled={pending.has(item.link?.mediaId ?? '')} />
                    </div>
                {/each}
                {#if hasMore}
                    <div class="pt-1 text-center">
                        <button
                            type="button"
                            class="rounded px-3 py-1.5 text-xs text-surface-400 hover:text-surface-200 disabled:opacity-50"
                            disabled={loading}
                            onclick={loadMore}>
                            {m.notifications_load_more()}
                        </button>
                    </div>
                {/if}
            {/if}
            {#if followedSeriesLoading || followedSeries.length > 0}
                <section
                    class="mt-3 rounded border border-surface-700 p-1.5"
                    aria-label={m.series_notifications_title()}>
                    <button
                        type="button"
                        class="flex w-full items-center gap-1.5 rounded px-1 py-1 text-left text-xs font-semibold text-surface-300 hover:text-surface-100"
                        aria-expanded={followedOpen}
                        aria-controls="notif-followed-series"
                        onclick={() => (followedOpen = !followedOpen)}>
                        <Icon
                            src={ChevronRight}
                            class="h-3.5 w-3.5 shrink-0 transition-transform {followedOpen
                                ? 'rotate-90'
                                : ''}"
                            aria-hidden="true" />
                        <span>
                            {m.series_notifications_title()}
                            {#if !followedSeriesLoading}({followedSeries.length}){/if}
                        </span>
                    </button>
                    {#if followedOpen}
                        <div id="notif-followed-series" class="px-1 pt-1">
                            {#if followedSeriesLoading}
                                <div class="h-7 animate-pulse rounded bg-surface-700/60"></div>
                            {:else}
                                {#each followedSeries as series (series.id)}
                                    <div class="flex items-center justify-between gap-2 py-1">
                                        <span class="truncate text-sm text-surface-200">
                                            {series.title || m.series_follow_unavailable()}
                                        </span>
                                        <button
                                            type="button"
                                            class="shrink-0 rounded p-1 text-surface-400 hover:bg-surface-700 hover:text-surface-100"
                                            aria-label={m.series_notifications_unfollow({
                                                title:
                                                    series.title || m.series_follow_unavailable(),
                                            })}
                                            title={m.series_notifications_unfollow({
                                                title:
                                                    series.title || m.series_follow_unavailable(),
                                            })}
                                            disabled={pending.has(series.id)}
                                            aria-disabled={pending.has(series.id)}
                                            onclick={() => unfollowSeries(series.id, series.title)}>
                                            <Icon src={BellSlash} class="h-4 w-4" />
                                        </button>
                                    </div>
                                {/each}
                            {/if}
                        </div>
                    {/if}
                </section>
            {/if}
            {#if mutedSeriesLoading || mutedSeries.length > 0}
                <section
                    class="mt-3 rounded border border-surface-700 p-1.5"
                    aria-label={m.series_notifications_not_interested_title()}>
                    <button
                        type="button"
                        class="flex w-full items-center gap-1.5 rounded px-1 py-1 text-left text-xs font-semibold text-surface-300 hover:text-surface-100"
                        aria-expanded={mutedOpen}
                        aria-controls="notif-muted-series"
                        onclick={() => (mutedOpen = !mutedOpen)}>
                        <Icon
                            src={ChevronRight}
                            class="h-3.5 w-3.5 shrink-0 transition-transform {mutedOpen
                                ? 'rotate-90'
                                : ''}"
                            aria-hidden="true" />
                        <span>
                            {m.series_notifications_not_interested_title()}
                            {#if !mutedSeriesLoading}({mutedSeries.length}){/if}
                        </span>
                    </button>
                    {#if mutedOpen}
                        <div id="notif-muted-series" class="px-1 pt-1">
                            {#if mutedSeriesLoading && mutedSeries.length === 0}
                                <div class="h-7 animate-pulse rounded bg-surface-700/60"></div>
                            {:else}
                                {#each mutedSeries as series (series.id)}
                                    {@const name = series.title || m.series_follow_unavailable()}
                                    <div class="flex items-center justify-between gap-2 py-1">
                                        <span class="truncate text-sm text-surface-200">
                                            {name}
                                        </span>
                                        <button
                                            type="button"
                                            class="shrink-0 rounded px-2 py-1 text-xs text-primary-400 hover:bg-surface-700 hover:text-primary-300"
                                            aria-label="{m.series_follow_undo()}: {name}"
                                            disabled={pending.has(series.id)}
                                            aria-disabled={pending.has(series.id)}
                                            onclick={() => undoMuted(series.id)}>
                                            {m.series_follow_undo()}
                                        </button>
                                    </div>
                                {/each}
                            {/if}
                        </div>
                    {/if}
                </section>
            {/if}
        </div>
    </div>
{/if}

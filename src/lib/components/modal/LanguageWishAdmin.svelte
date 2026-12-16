<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<script lang="ts">
    /**
     * LanguageWishAdmin - admin tools of the title modal: view, set or reset the
     * audio and subtitle language wish of this title (any requester's).
     *
     * Renders nothing, and makes no request, unless the layout says the viewer is
     * a full admin with FEATURE_ARR_ADMIN_TOOLS on. Presentation only: the
     * endpoint re-checks role and flag on the server.
     */
    import { page } from '$app/stores';
    import * as m from '$lib/paraglide/messages';
    import * as contentApi from '$lib/api/content';
    import { toasts } from '$lib/stores/toast.store';
    import LanguageWishPicker from '$lib/components/LanguageWishPicker.svelte';
    import type { LanguageWishResponse } from '$lib/schemas/arr-language-wish';

    interface Props {
        mediaType: 'movie' | 'tv';
        tmdbId: string | number | undefined;
    }

    let { mediaType, tmdbId }: Props = $props();

    let enabled = $derived(
        $page.data?.arrAdminTools === true && $page.data?.user?.isAdmin === true,
    );
    let tmdb = $derived.by(() => {
        const text = String(tmdbId ?? '');
        return /^[1-9]\d{0,9}$/.test(text) && Number(text) <= 2147483647 ? Number(text) : undefined;
    });

    let loaded = $state<LanguageWishResponse | null>(null);
    let refused = $state(false);
    let audio = $state('');
    let subtitles = $state<string[]>([]);
    let busy = $state(false);
    // The title the loaded wish belongs to; a saved answer for another title is dropped.
    let currentKey = $derived(`${mediaType}:${tmdb ?? ''}`);

    function adopt(data: LanguageWishResponse) {
        loaded = data;
        audio = data.wish?.audio[0] ?? '';
        subtitles = data.wish?.subtitles ?? [];
    }

    $effect(() => {
        if (!enabled || refused || tmdb === undefined) {
            loaded = null;
            return;
        }
        const controller = new AbortController();
        // Never show the previous title's wish while this one loads.
        loaded = null;
        contentApi
            .getLanguageWish({ mediaType, tmdb }, controller.signal)
            .then((result) => {
                if (controller.signal.aborted) return;
                if (result.status === 403 || result.status === 404) refused = true;
                if (result.data && !result.error) adopt(result.data);
                else loaded = null;
            })
            .catch(() => {
                if (!controller.signal.aborted) loaded = null;
            });
        return () => controller.abort();
    });

    /** Read the title's wish back from the server, so a clear is shown as it is, not as assumed. */
    async function reload(target: { mediaType: 'movie' | 'tv'; tmdb: number }, key: string) {
        const result = await contentApi.getLanguageWish(target);
        if (key !== currentKey) return;
        if (result.data && !result.error) adopt(result.data);
        else toasts.error(m.request_language_admin_failed());
    }

    async function save() {
        if (tmdb === undefined || busy) return;
        const key = currentKey;
        const target = { mediaType, tmdb };
        busy = true;
        try {
            // Nothing wished on either side is the server default: remove the wish.
            if (!audio && subtitles.length === 0) {
                const result = await contentApi.deleteLanguageWish(target);
                if (key !== currentKey) return;
                if (!result.error) {
                    await reload(target, key);
                    toasts.success(m.request_language_admin_saved());
                } else {
                    toasts.error(m.request_language_admin_failed());
                }
                return;
            }
            const result = await contentApi.putLanguageWish({
                mediaType,
                tmdbId: tmdb,
                audio: audio ? [audio] : [],
                subtitles,
            });
            if (key !== currentKey) return;
            if (result.data && !result.error) {
                adopt(result.data);
                toasts.success(m.request_language_admin_saved());
            } else {
                toasts.error(m.request_language_admin_failed());
            }
        } catch {
            toasts.error(m.request_language_admin_failed());
        } finally {
            busy = false;
        }
    }

    async function clear() {
        if (tmdb === undefined || busy) return;
        const key = currentKey;
        busy = true;
        try {
            const result = await contentApi.deleteLanguageWish({ mediaType, tmdb });
            if (key !== currentKey) return;
            if (!result.error) {
                await reload({ mediaType, tmdb }, key);
            } else {
                toasts.error(m.request_language_admin_failed());
            }
        } catch {
            toasts.error(m.request_language_admin_failed());
        } finally {
            busy = false;
        }
    }
</script>

{#if enabled && loaded}
    <section class="mt-4" data-testid="language-wish-admin">
        <h3 class="text-sm font-semibold text-surface-200 mb-2">
            {m.request_language_admin_heading()}
        </h3>
        {#if !loaded.wish}
            <p class="text-sm text-surface-400 mb-2">{m.request_language_admin_none()}</p>
        {/if}
        <LanguageWishPicker
            options={loaded.options}
            {audio}
            {subtitles}
            idPrefix="admin-language-wish"
            disabled={busy}
            onchange={(next) => {
                audio = next.audio;
                subtitles = next.subtitles;
            }} />
        <div class="mt-3 flex gap-2">
            <button type="button" class="btn btn-sm variant-filled-primary" disabled={busy} onclick={save}>
                {m.request_language_admin_save()}
            </button>
            {#if loaded.wish}
                <button
                    type="button"
                    class="btn btn-sm variant-ghost-surface"
                    disabled={busy}
                    onclick={clear}>
                    {m.request_language_admin_clear()}
                </button>
            {/if}
        </div>
    </section>
{/if}

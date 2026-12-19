<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
	DescriptionsToggle.svelte

	The "Include descriptions" (full-text) toggle of a search header: a button
	with the document icon and, from sm up, its short label. Shared by the
	search overlay's header and the homepage box.
-->
<script lang="ts">
    import { Icon, DocumentText } from 'svelte-hero-icons';
    import * as m from '$lib/paraglide/messages';

    interface Props {
        fulltextMode: boolean;
        /** The description pass is still running: a spinner replaces the icon. */
        loading?: boolean;
        ontoggle?: () => void;
    }

    let { fulltextMode, loading = false, ontoggle }: Props = $props();
</script>

<button
    type="button"
    aria-label={m.search_include_descriptions()}
    title={m.search_include_descriptions()}
    aria-pressed={fulltextMode}
    aria-busy={loading}
    data-testid="search-descriptions-toggle"
    onclick={() => ontoggle?.()}
    class="description-toggle flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-primary-400 {fulltextMode
        ? 'bg-primary-500/15 text-primary-300'
        : 'text-surface-300 hover:bg-white/5 hover:text-white'}">
    {#if loading}
        <span
            role="status"
            aria-label={m.search_descriptions_loading()}
            class="loading-spinner w-4 h-4"></span>
    {:else}
        <Icon src={DocumentText} class="w-5 h-5" />
    {/if}
    <span class="hidden sm:inline">{m.search_descriptions_short()}</span>
</button>

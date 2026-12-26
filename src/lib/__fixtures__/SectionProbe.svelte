<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->
<script lang="ts">
    import type { PageSection, UniversalMediaItem } from '$lib/types/server-driven-ui';
    let {
        section,
        onitemMarkWatched,
    }: {
        section: PageSection;
        onitemMarkWatched?: (data: { section: PageSection; item: UniversalMediaItem }) => void;
    } = $props();
</script>

{#each section.items as item (item.id)}
    <button data-testid="card" onclick={() => onitemMarkWatched?.({ section, item })}
        >{item.title}</button>
{/each}

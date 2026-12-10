<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<script lang="ts">
    let { seriesId }: { seriesId: string; title: string } = $props();
</script>

<div data-testid="series-follow-button" data-series-id={seriesId}></div>

<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->
<script lang="ts">
    interface Coordinates {
        seasonNumber: number;
        episodeNumber: number;
    }
    let {
        nextEpisode = null,
        justMarkedEpisode = null,
        onclick,
    }: {
        nextEpisode?: Coordinates | null;
        justMarkedEpisode?: Coordinates | null;
        onclick?: () => void;
    } = $props();
</script>

<button data-testid="watched" {onclick}
    >{justMarkedEpisode
        ? `undo E${justMarkedEpisode.episodeNumber}`
        : nextEpisode
          ? `mark E${nextEpisode.episodeNumber}`
          : 'none'}</button>

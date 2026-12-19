// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The state of the curated list row's switcher: which pill is selected, which
 * posters are shown and which are cached for this modal session.
 *
 * `reset` (the box opened, or new data arrived) selects the day's pick again
 * and drops what was fetched. `select` swaps at once when the pill's posters
 * are cached; otherwise it keeps the old posters, fetches the pill once and
 * swaps when the answer is in. A failed fetch changes nothing visible: the
 * selection goes back to the pill whose posters are shown. A later selection
 * supersedes an earlier one that is still loading.
 *
 * @module components/home-assistant/box-list-row
 */

import { getHomeListRow } from '$lib/api/ai';
import type { HomeListRow, HomeTile } from '$lib/schemas/assistant-ui.js';

export class ListRowSwitcher {
    /** The selected pill (a pill that is loading is already selected). */
    selectedId = $state('');
    /** The pill whose posters are on screen. */
    shownId = $state('');
    tiles = $state.raw<HomeTile[]>([]);
    loading = $state(false);

    // Not reactive on purpose: nothing renders from it, `tiles` is what is shown.
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    #cache = new Map<string, HomeTile[]>();
    #ticket = 0;

    reset(row: HomeListRow | null): void {
        this.#ticket++;
        this.#cache.clear();
        this.loading = false;
        this.selectedId = row?.id ?? '';
        this.shownId = row?.id ?? '';
        this.tiles = row?.tiles ?? [];
        if (row) this.#cache.set(row.id, row.tiles);
    }

    async select(id: string): Promise<void> {
        if (id === this.selectedId) return;
        const cached = this.#cache.get(id);
        const ticket = ++this.#ticket;
        this.selectedId = id;
        if (cached) {
            this.tiles = cached;
            this.shownId = id;
            this.loading = false;
            return;
        }
        this.loading = true;
        let tiles: HomeTile[] | null;
        try {
            const result = await getHomeListRow(id);
            tiles = result.data && !result.error ? (result.data.tiles as HomeTile[]) : null;
        } catch {
            tiles = null;
        }
        // A newer selection (or a reset) took over meanwhile.
        if (ticket !== this.#ticket) return;
        this.loading = false;
        if (tiles) {
            this.#cache.set(id, tiles);
            this.tiles = tiles;
            this.shownId = id;
        } else {
            this.selectedId = this.shownId;
        }
    }
}

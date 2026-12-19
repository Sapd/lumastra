// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The poster row of the modal's first screen: which tiles show, what their
 * second line says, and which chips the row makes redundant. Pure rules; the
 * markup is BoxTiles.svelte.
 */

import type { HomeChip, HomeTile } from '$lib/schemas/assistant-ui.js';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
import { getExternalIdFor } from '$lib/utils/external-ids.js';

/** Fewer tiles than this are not worth a row. */
export const MIN_TILES = 2;
/** Text chips kept under the row: the ones a poster cannot say. */
export const MAX_CHIPS_UNDER_TILES = 4;

/** The title a tile shows: the series for an episode card. */
export function tileTitle(tile: HomeTile): string {
    return tile.movie.episode?.seriesTitle ?? tile.movie.title;
}

/** "S3E5" for a series in progress; null for the kinds that name themselves. */
export function tileEpisodeCode(tile: HomeTile): string | null {
    const episode = tile.movie.episode;
    return episode ? `S${episode.seasonNumber}E${episode.episodeNumber}` : null;
}

/** The internal id a tile or chip card stands for (the series, for an episode). */
function cardId(movie: RecommendedMovie): string | null {
    return getExternalIdFor(movie.externalIds, 'internal') ?? null;
}

function chipCardId(chip: HomeChip): string | null {
    if (chip.kind !== 'resolved') return null;
    for (const block of chip.ui) {
        if (block.type === 'cards' && block.items[0]) return cardId(block.items[0]);
    }
    return null;
}

const fold = (text: string): string => text.trim().toLowerCase();

/** An AI chip asking for similar titles (its en and de wordings), not about the title itself. */
const LIKE_CHIP = /^(something like|more like|etwas wie|mehr in der art von)\b/i;

/**
 * The chips under the poster row: those that name a title a tile already shows
 * (the "continue" and "new episode" chips) are left out, and four stay at most.
 * Without a row nothing is left out.
 */
export function chipsUnderTiles(
    chips: readonly HomeChip[],
    tiles: readonly HomeTile[],
): readonly HomeChip[] {
    if (tiles.length < MIN_TILES) return chips;
    const ids = new Set(tiles.flatMap((tile) => cardId(tile.movie) ?? []));
    const titles = new Set(tiles.map((tile) => fold(tileTitle(tile))));
    // A series already shown as a continue or new tile: "Where was I in X?" and
    // "What happens next in X?" say what the tile says. "Something like X" does not.
    const shownSeries = tiles
        .filter((tile) => tile.kind !== 'pick')
        .map((tile) => fold(tileTitle(tile)))
        .filter((title) => title.length > 0);
    return chips
        .filter((chip) => {
            const id = chipCardId(chip);
            if (id && ids.has(id)) return false;
            if (chip.kind === 'ai' && !LIKE_CHIP.test(chip.text)) {
                const text = fold(chip.text);
                if (shownSeries.some((title) => text.includes(title))) return false;
            }
            return !(
                chip.kind === 'history' &&
                chip.template === 'continue' &&
                titles.has(fold(chip.title ?? ''))
            );
        })
        .slice(0, MAX_CHIPS_UNDER_TILES);
}

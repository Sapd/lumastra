// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Fills the episode part of assistant cards with what only the database knows:
 * the user's resume position and the trickplay frame width. One query for all
 * cards of an answer; a failing read leaves the cards as they are (the card
 * then shows the still and no progress).
 *
 * @module server/assistant/episode-card-extras
 */

import type postgres from 'postgres';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';
import type { UserId } from '$lib/shared/user-id';
import { getEpisodeCardExtras } from '../database/queries/assistant-episode-card.queries.js';

export async function withEpisodeCardExtras(
    sql: postgres.Sql,
    userId: UserId | null,
    cards: RecommendedMovie[],
): Promise<RecommendedMovie[]> {
    const ids = cards.flatMap((card) => (card.episode ? [card.episode.id] : []));
    if (ids.length === 0) return cards;
    let extras: Awaited<ReturnType<typeof getEpisodeCardExtras>>;
    try {
        extras = await getEpisodeCardExtras(sql, userId, ids);
    } catch {
        return cards;
    }
    return cards.map((card) => {
        const found = card.episode ? extras.get(card.episode.id) : undefined;
        if (!card.episode || !found) return card;
        return {
            ...card,
            episode: {
                ...card.episode,
                ...(card.episode.resumeSeconds === undefined && found.resumeSeconds
                    ? { resumeSeconds: found.resumeSeconds }
                    : {}),
                ...(found.trickplayWidth ? { trickplayWidth: found.trickplayWidth } : {}),
            },
        };
    });
}

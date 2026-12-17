// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What an assistant episode card needs beyond the episode row: where THIS user
 * stopped, and whether the episode has trickplay frames (and at what width).
 *
 * Only ever called with episode ids of cards that an access-checked tool
 * result produced; it reads the user's own state and the trickplay params, no
 * media rows.
 *
 * @module queries/assistant-episode-card
 */

import type postgres from 'postgres';
import type { UserId } from '$lib/shared/user-id';

/** Below this a "resume position" is a peek, not a place to continue from. */
export const MIN_CARD_RESUME_SECONDS = 10;
/** The frame width the card prefers: the card is at most ~480px wide. */
const PREFERRED_TRICKPLAY_WIDTH = 320;

export interface EpisodeCardExtras {
    /** Whole seconds, only when the user is part-way through (not watched). */
    resumeSeconds?: number;
    trickplayWidth?: number;
}

interface ExtrasRow {
    id: string;
    resume_ms: string | number | null;
    watched: boolean | null;
    width: number | null;
}

/** Extras per episode id. Episodes without any are absent. `userId` null: no resume. */
export async function getEpisodeCardExtras(
    sql: postgres.Sql,
    userId: UserId | null,
    episodeIds: readonly string[],
): Promise<Map<string, EpisodeCardExtras>> {
    const out = new Map<string, EpisodeCardExtras>();
    const ids = [...new Set(episodeIds)].slice(0, 50);
    if (ids.length === 0) return out;
    const rows = await sql<ExtrasRow[]>`
        SELECT ids.id,
               st.resume_position_ms AS resume_ms,
               st.is_watched AS watched,
               tp.width
        FROM unnest(${ids}::uuid[]) AS ids(id)
        LEFT JOIN user_media_state st
               ON ${userId}::uuid IS NOT NULL
              AND st.user_id = ${userId}::uuid
              AND st.media_id = ids.id
        LEFT JOIN LATERAL (
            SELECT t.width
            FROM trickplay_params t
            WHERE t.media_item_id = ids.id
            ORDER BY abs(t.width - ${PREFERRED_TRICKPLAY_WIDTH}), t.width
            LIMIT 1
        ) tp ON TRUE
    `;
    for (const row of rows) {
        const resume =
            row.resume_ms != null && !row.watched ? Math.floor(Number(row.resume_ms) / 1000) : 0;
        const extras: EpisodeCardExtras = {
            ...(resume >= MIN_CARD_RESUME_SECONDS ? { resumeSeconds: resume } : {}),
            ...(row.width ? { trickplayWidth: Number(row.width) } : {}),
        };
        if (Object.keys(extras).length > 0) out.set(row.id, extras);
    }
    return out;
}

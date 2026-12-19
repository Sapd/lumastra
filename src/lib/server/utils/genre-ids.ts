// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Normalise a stored `provider_metadata.metadata.genres` value to TMDB genre ids.
 *
 * Providers wrote two shapes: a bare id array (`[99, 18]`) and TMDB's raw
 * `[{ id: 99, name: 'Documentary' }]`. Consumers expect `number[]`; an object
 * slipped through as "[object Object]" in the Trends card subtitle.
 */
export function normalizeGenreIds(raw: unknown): number[] {
    if (!Array.isArray(raw)) return [];
    const ids: number[] = [];
    for (const g of raw) {
        const v = g !== null && typeof g === 'object' ? (g as { id?: unknown }).id : g;
        const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
        if (typeof n === 'number' && Number.isFinite(n)) ids.push(n);
    }
    return ids;
}

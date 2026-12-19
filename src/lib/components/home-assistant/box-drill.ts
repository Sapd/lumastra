// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pure rules of the season/episode drill-in under a series result: the
 * rows, which one is "next up", how typed text narrows a level, and what each
 * key does given where the caret is. No DOM, no state; BoxDrill (the rune
 * module) and the tests use these.
 */

import type { SearchResultItem } from '$lib/api/content';

export interface DrillSeason {
    id: string;
    number: number;
    title: string;
    episodeCount: number;
    watchedCount: number;
    /** The server's link to this season's episodes. */
    episodesHref: string;
}

export interface DrillEpisode {
    id: string;
    number: number;
    seasonNumber: number;
    title: string;
    durationMs: number | undefined;
    watched: boolean;
    /** Has a file: can be played from the list. */
    playable: boolean;
    /** Share watched so far, 0..1: above 0 only for an episode in progress (not finished). */
    progress: number;
    /** The episode as a search row, so it opens and plays like any other. */
    item: SearchResultItem;
}

/** Below this an episode counts as not started (a few seconds of a skipped intro). */
export const DRILL_STARTED_MIN = 0.02;

/** The in-progress share of an episode: 0 when finished, untouched or barely started. */
export function episodeProgress(item: SearchResultItem): number {
    const progress = item.progress;
    if (!progress || progress.finished) return 0;
    const fraction =
        progress.fraction ??
        (progress.positionMs != null && progress.durationMs
            ? progress.positionMs / progress.durationMs
            : 0);
    return fraction >= DRILL_STARTED_MIN ? Math.min(1, fraction) : 0;
}

/** The id of the episode that stands out: the first unwatched one that can be played, else the first unwatched; null when all are watched. */
export function nextUpEpisodeId(episodes: readonly DrillEpisode[]): string | null {
    const open = episodes.find((episode) => !episode.watched && episode.playable);
    const any = open ?? episodes.find((episode) => !episode.watched);
    return any?.id ?? null;
}

/** Season order: 1, 2, 3 … with specials (season 0) last. */
export function orderSeasons<T extends { number: number }>(seasons: readonly T[]): T[] {
    return [...seasons].sort((a, b) => {
        if ((a.number === 0) !== (b.number === 0)) return a.number === 0 ? 1 : -1;
        return a.number - b.number;
    });
}

/** The season to preselect: the first with unwatched episodes (not specials first), else the first. */
export function nextUpSeasonIndex(seasons: readonly DrillSeason[]): number {
    const open = seasons.findIndex(
        (season) =>
            season.number !== 0 &&
            season.episodeCount > 0 &&
            season.watchedCount < season.episodeCount,
    );
    return open >= 0 ? open : 0;
}

/** The episode to preselect: the first unwatched one that can be played, else the first. */
export function nextUpEpisodeIndex(episodes: readonly DrillEpisode[]): number {
    const open = episodes.findIndex((episode) => !episode.watched && episode.playable);
    if (open >= 0) return open;
    const unwatched = episodes.findIndex((episode) => !episode.watched);
    return unwatched >= 0 ? unwatched : 0;
}

/**
 * What the typed filter asks of a level: "4" a number, "s2e4" a season and an
 * episode, "e4" an episode, anything else a title fragment.
 */
export interface DrillFilter {
    season?: number;
    episode?: number;
    text?: string;
}

export function parseDrillFilter(raw: string): DrillFilter {
    const text = raw.trim().toLowerCase();
    if (!text) return {};
    const code = /^s(\d+)(?:\s*e(\d+))?$/.exec(text) ?? /^()e(\d+)$/.exec(text);
    if (code) {
        return {
            season: code[1] ? Number(code[1]) : undefined,
            episode: code[2] ? Number(code[2]) : undefined,
        };
    }
    if (/^\d+$/.test(text)) return { episode: Number(text), season: Number(text) };
    return { text };
}

/** A number matches while it is being typed: "1" shows 1 and 10-19, "12" only 12 and 120-129. */
function numberStartsWith(value: number, typed: number): boolean {
    return String(value).startsWith(String(typed));
}

export function seasonMatches(season: DrillSeason, raw: string): boolean {
    const filter = parseDrillFilter(raw);
    if (filter.text) return season.title.toLowerCase().includes(filter.text);
    if (filter.season !== undefined) return numberStartsWith(season.number, filter.season);
    // "e4" alone says nothing about seasons.
    return true;
}

export function episodeMatches(episode: DrillEpisode, raw: string): boolean {
    const filter = parseDrillFilter(raw);
    if (filter.text) return episode.title.toLowerCase().includes(filter.text);
    // A bare number is an episode number here (the season is already chosen);
    // "s2e4" must name this season.
    const bare = /^\d+$/.test(raw.trim());
    if (!bare && filter.season !== undefined && filter.season !== episode.seasonNumber) {
        return false;
    }
    if (filter.episode !== undefined) return numberStartsWith(episode.number, filter.episode);
    return true;
}

/** The typed part of the input once the original text is taken off: what narrows the level. */
export function drillFilterText(draft: string, consumed: string): string {
    return draft.startsWith(consumed) ? draft.slice(consumed.length).trim() : '';
}

/** The longest shared start of two strings. */
export function commonPrefix(a: string, b: string): string {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return a.slice(0, i);
}

// ── Keys ────────────────────────────────────────────────────────────────────

export interface DrillKeyContext {
    key: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    isComposing: boolean;
    /** The input's whole text, and where the caret / selection is. */
    value: string;
    selectionStart: number;
    selectionEnd: number;
}

export type DrillKeyAction = 'down' | 'up' | 'activate' | 'play' | 'forward' | 'back';

const hasModifier = (ctx: DrillKeyContext): boolean => ctx.ctrlKey || ctx.metaKey || ctx.altKey;
const collapsed = (ctx: DrillKeyContext): boolean => ctx.selectionStart === ctx.selectionEnd;

/**
 * At the top level: Right Arrow on a picked series row goes in, only when it
 * would otherwise do nothing, that is with the caret at the very end of a
 * one-line input and nothing selected. Anything else is the caret's.
 */
export function topLevelKey(ctx: DrillKeyContext, seriesPicked: boolean): 'enter-series' | null {
    if (ctx.key !== 'ArrowRight' || !seriesPicked) return null;
    if (ctx.isComposing || ctx.shiftKey || hasModifier(ctx)) return null;
    if (ctx.value.includes('\n')) return null;
    if (!collapsed(ctx) || ctx.selectionEnd !== ctx.value.length) return null;
    return 'enter-series';
}

/**
 * Inside the drill. null leaves the key to the input (caret, typing).
 * `rowKind` is what the picked row is (a season drills, an episode opens).
 */
export function drillKey(ctx: DrillKeyContext): DrillKeyAction | null {
    if (ctx.isComposing) return null;
    const multiline = ctx.value.includes('\n');
    switch (ctx.key) {
        case 'ArrowDown':
        case 'ArrowUp':
            if (multiline || ctx.shiftKey || hasModifier(ctx)) return null;
            return ctx.key === 'ArrowDown' ? 'down' : 'up';
        case 'ArrowRight':
            // Into the picked season, from the end of a one-line input.
            if (multiline || ctx.shiftKey || hasModifier(ctx)) return null;
            if (!collapsed(ctx) || ctx.selectionEnd !== ctx.value.length) return null;
            return 'forward';
        case 'ArrowLeft':
            // One level out, only where the caret has nowhere left to go.
            if (ctx.shiftKey || hasModifier(ctx)) return null;
            if (!collapsed(ctx) || ctx.selectionStart !== 0) return null;
            return 'back';
        case 'Backspace':
            if (ctx.value !== '' || ctx.shiftKey || hasModifier(ctx)) return null;
            return 'back';
        case 'Enter':
            if (ctx.shiftKey) return null;
            return ctx.ctrlKey || ctx.metaKey ? 'play' : 'activate';
        default:
            return null;
    }
}

// ── Rows as search results ──────────────────────────────────────────────────

/**
 * An episode of the list as a search row: the episode handlers (open the
 * details, play) take exactly that. The series fills in what an episode
 * collection leaves out.
 */
export function episodeAsResult(
    episode: SearchResultItem,
    series: SearchResultItem,
    seasonNumber: number,
): SearchResultItem {
    const seriesRef = episode.context?.series ?? {
        id: series.id,
        catalogId: series.catalogId,
        title: series.title,
    };
    return {
        ...episode,
        type: 'episode',
        context: { ...episode.context, series: seriesRef, seasonNumber },
    };
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The season/episode drill-in under a series result in the homepage box:
 * seasons, then the episodes of one season, in place of the result list.
 * Runes state, the loading and the rules for moving between levels; the pure
 * rules (order, next up, filters, keys) are in box-drill.ts. No DOM here.
 *
 * The input keeps the user's text while drilled in. `searchBase` is that text
 * at the moment of drilling: the search underneath stays frozen on it (the
 * host feeds it to the search instead of the draft), so going back shows the
 * very same list. Typing after it narrows the current level locally.
 */

import * as contentApi from '$lib/api/content';
import type { SearchResultItem } from '$lib/api/content';
import * as m from '$lib/paraglide/messages.js';
import {
    commonPrefix,
    drillFilterText,
    episodeAsResult,
    episodeProgress,
    episodeMatches,
    nextUpEpisodeIndex,
    nextUpSeasonIndex,
    orderSeasons,
    seasonMatches,
    type DrillEpisode,
    type DrillSeason,
} from './box-drill';

export type DrillLevel = 'none' | 'seasons' | 'episodes';
export type DrillStatus = 'loading' | 'ready' | 'error' | 'unavailable';

export const DRILL_ID = 'home-assistant-drill';
/** Level-prefixed, so an id never names a node of the other level. */
export const drillOptionId = (level: Exclude<DrillLevel, 'none'>, index: number): string =>
    `${DRILL_ID}-${level}-${index}`;

const HTTP_NOT_FOUND = 404;

export class BoxDrill {
    level = $state<DrillLevel>('none');
    series = $state<SearchResultItem | null>(null);
    season = $state<DrillSeason | null>(null);
    seasons = $state<DrillSeason[]>([]);
    episodes = $state<DrillEpisode[]>([]);
    status = $state<DrillStatus>('loading');
    /** The picked row of the visible rows of this level. */
    active = $state(0);
    /** Spoken by the polite live region when a level has loaded. */
    announcement = $state('');
    /** What the input holds beyond the part already spent on earlier levels. */
    typed = $state('');

    /** The input's text when the drill began: the query the list underneath belongs to. */
    searchBase = $state('');
    /** The part of the input that earlier levels used up; what follows narrows this level. */
    private consumed = '';
    /** A single-season series has no seasons level to go back to. */
    private skippedSeasons = false;
    /** The seasons row that was picked when a season was opened. */
    private seasonActive = 0;
    private controller: AbortController | null = null;
    /** Counts level changes: a response for an older one is dropped. */
    private generation = 0;
    // Plain cache, not state: nothing renders from it directly.
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    private readonly seasonCache = new Map<string, DrillSeason[]>();

    readonly isActive = $derived(this.level !== 'none');

    readonly rows = $derived.by<readonly (DrillSeason | DrillEpisode)[]>(() => {
        if (this.status !== 'ready') return [];
        if (this.level === 'seasons') {
            return this.seasons.filter((season) => seasonMatches(season, this.typed));
        }
        if (this.level === 'episodes') {
            return this.episodes.filter((episode) => episodeMatches(episode, this.typed));
        }
        return [];
    });
    readonly activeRow = $derived(this.rows[this.active] ?? null);

    /** "Seasons of X" / "Season 2 of X": the listbox's name and the breadcrumb. */
    readonly label = $derived.by(() => {
        const title = this.series?.title ?? '';
        if (this.level === 'episodes' && this.season) {
            return this.season.number === 0
                ? `${m.home_drill_specials()} · ${title}`
                : m.home_drill_season_label({ number: this.season.number, series: title });
        }
        return m.home_drill_seasons_label({ series: title });
    });

    // ── Entering, leaving ───────────────────────────────────────────────────

    /** Drill into a series row; `draft` is what the input holds now. */
    enterSeries(series: SearchResultItem, draft: string): void {
        this.abort();
        this.series = series;
        this.searchBase = draft;
        this.consumed = draft;
        this.typed = '';
        this.season = null;
        this.seasons = [];
        this.episodes = [];
        this.skippedSeasons = false;
        this.level = 'seasons';
        void this.loadSeasons();
    }

    /** Drill into a season row. */
    enterSeason(season: DrillSeason, draft: string): void {
        this.seasonActive = this.active;
        this.openSeason(season, draft, false);
    }

    /**
     * One level out. Returns false at the top of the drill (it is left, the
     * list underneath shows again). Never touches the text of the input.
     */
    back(draft: string): boolean {
        if (this.level === 'none') return false;
        this.abort();
        if (this.level === 'episodes' && !this.skippedSeasons) {
            this.level = 'seasons';
            this.season = null;
            this.episodes = [];
            this.typed = '';
            this.consumed = draft;
            this.status = 'ready';
            this.active = this.seasonActive;
            this.announce(this.seasonsAnnouncement());
            return true;
        }
        this.exit();
        return false;
    }

    /** Leave the drill altogether (the query changed, the modal closed). */
    exit(): void {
        this.abort();
        this.level = 'none';
        this.series = null;
        this.season = null;
        this.seasons = [];
        this.episodes = [];
        this.typed = '';
        this.announcement = '';
        this.skippedSeasons = false;
    }

    /** The modal closed: nothing is kept, not even the seasons. */
    dispose(): void {
        this.exit();
        this.seasonCache.clear();
    }

    /** What the input now holds: narrows the level, or ends the drill when the query was changed. */
    syncDraft(draft: string): void {
        if (this.level === 'none') return;
        if (draft === '') {
            this.typed = '';
            return;
        }
        if (!draft.startsWith(this.searchBase)) {
            // Edited into something else: a new query, not a filter.
            this.exit();
            return;
        }
        if (!draft.startsWith(this.consumed)) {
            this.consumed = commonPrefix(draft, this.consumed);
        }
        const typed = drillFilterText(draft, this.consumed);
        if (typed !== this.typed) {
            this.typed = typed;
            this.active = 0;
        }
    }

    /** Try the failed level again. */
    retry(draft: string): void {
        if (this.level === 'seasons') void this.loadSeasons();
        else if (this.level === 'episodes' && this.season) {
            this.openSeason(this.season, draft, this.skippedSeasons);
        }
    }

    move(step: 1 | -1): void {
        const count = this.rows.length;
        if (count === 0) return;
        this.active = (this.active + step + count) % count;
    }

    // ── Loading ─────────────────────────────────────────────────────────────

    private abort(): void {
        this.generation += 1;
        this.controller?.abort();
        this.controller = null;
    }

    private announce(text: string): void {
        this.announcement = text;
    }

    private seasonsAnnouncement(): string {
        return m.home_drill_announce_seasons({
            series: this.series?.title ?? '',
            count: this.seasons.length,
        });
    }

    private static episodeCount(count: number): string {
        return count === 1 ? m.home_drill_episodes_one() : m.home_drill_episodes_many({ count });
    }

    private fail(code: number): void {
        this.status = code === HTTP_NOT_FOUND ? 'unavailable' : 'error';
    }

    private async loadSeasons(): Promise<void> {
        const series = this.series;
        if (!series) return;
        const seriesId = series.catalogId ?? series.id;
        const cached = this.seasonCache.get(seriesId);
        if (cached) {
            this.seasonsLoaded(cached);
            return;
        }
        this.status = 'loading';
        const generation = this.generation;
        const controller = new AbortController();
        this.controller = controller;
        const result = await contentApi
            .getSeriesSeasons(seriesId, { signal: controller.signal })
            .catch(() => null);
        // The list this answer was for is gone (back, another series, closed).
        if (generation !== this.generation || controller.signal.aborted) return;
        if (this.controller === controller) this.controller = null;
        if (!result?.data) {
            this.fail(result?.status ?? 0);
            return;
        }
        const seasons = orderSeasons(
            result.data.items.map<DrillSeason>((season) => ({
                id: season.id,
                number: season.seasonNumber,
                title: season.title,
                episodeCount: season.episodeCount,
                watchedCount: season.watchedCount,
                episodesHref: season.episodes.href,
            })),
        );
        this.seasonCache.set(seriesId, seasons);
        this.seasonsLoaded(seasons);
    }

    private seasonsLoaded(seasons: DrillSeason[]): void {
        this.seasons = seasons;
        if (seasons.length === 1) {
            // One season: the seasons level would be a list of one.
            this.skippedSeasons = true;
            this.openSeason(seasons[0], this.consumed, true);
            return;
        }
        this.status = 'ready';
        this.active = nextUpSeasonIndex(seasons);
        this.announce(this.seasonsAnnouncement());
    }

    private openSeason(season: DrillSeason, draft: string, skipped: boolean): void {
        this.abort();
        this.skippedSeasons = skipped;
        this.season = season;
        this.level = 'episodes';
        this.episodes = [];
        this.status = 'loading';
        this.consumed = draft;
        this.typed = '';
        this.active = 0;
        void this.loadEpisodes(season);
    }

    private async loadEpisodes(season: DrillSeason): Promise<void> {
        const series = this.series;
        if (!series) return;
        const generation = this.generation;
        const controller = new AbortController();
        this.controller = controller;
        const result = await contentApi
            .getSeriesEpisodes(series.catalogId ?? series.id, season.number, {
                href: season.episodesHref || undefined,
                signal: controller.signal,
            })
            .catch(() => null);
        if (generation !== this.generation || controller.signal.aborted) return;
        if (this.controller === controller) this.controller = null;
        if (!result?.data) {
            this.fail(result?.status ?? 0);
            return;
        }
        this.episodes = result.data.items.map<DrillEpisode>((episode) => {
            const item = episodeAsResult(episode as SearchResultItem, series, season.number);
            return {
                id: episode.id,
                number: episode.context?.episodeNumber ?? 0,
                seasonNumber: season.number,
                title: episode.title,
                durationMs: episode.durationMs,
                watched: episode.progress?.finished === true,
                progress: episodeProgress(item),
                playable:
                    episode.availability?.hasFile ?? episode.availability?.isAvailable ?? false,
                item,
            };
        });
        this.status = 'ready';
        this.active = nextUpEpisodeIndex(this.episodes);
        this.announce(
            m.home_drill_announce_season({
                season:
                    season.number === 0
                        ? m.home_drill_specials()
                        : m.home_drill_season({ number: season.number }),
                episodes: BoxDrill.episodeCount(this.episodes.length),
            }),
        );
    }
}

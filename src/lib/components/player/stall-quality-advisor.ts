// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * StallQualityAdvisor — decides when to offer a lower quality after stalls.
 *
 * In Original quality the web player gets ONE rendition: the source video,
 * copied. There is no lower rung for hls.js or Safari's AVPlayer to fall back
 * to, so a connection that sits just under the file's bitrate stalls at every
 * high-bitrate scene, and a resume lands on the same scene and stalls again
 * (prod 2026-12-13: an iPhone stalled at the episode's 11 Mbit/s peak and its
 * neighbours while the median was 5.3 Mbit/s). A transcode at a capped bitrate
 * plays through the same scenes. This module only DECIDES; the controller
 * shows the offer and applies the profile for the current session.
 *
 * Offer when either:
 *  - `STALL_COUNT_THRESHOLD` genuine stalls land within `STALL_WINDOW_MS`, or
 *  - one stall is still unresolved after `LONG_STALL_MS`.
 * A stall counts only after `MIN_STALL_MS` (see `StallOfferTracker`).
 * "Genuine" is the caller's job: startup, seeks and watch-party pauses are
 * filtered before `noteStall()` is called. After a dismiss the advisor stays
 * quiet until `reset()`, so a viewer who said no is not asked again.
 */

import type { QualityMode, TranscodingProfile } from '$lib/types/playback';

export const STALL_COUNT_THRESHOLD = 2;
export const STALL_WINDOW_MS = 5 * 60_000;
export const LONG_STALL_MS = 10_000;
/** A stall counts only once it has lasted this long; shorter hiccups are noise. */
export const MIN_STALL_MS = 1_000;

/**
 * Fraction of the source's AVERAGE bitrate the step-down profile may use. Peaks
 * run about twice the average (prod S03E01: median 5.3, max 11.1 Mbit/s), and
 * a capped transcode flattens them, so roughly two thirds is enough. 0.6 would
 * miss the 4 Mbps rung for a 6.66 Mbit/s file by 2 kbit/s.
 */
export const STEP_DOWN_BITRATE_FACTOR = 0.65;

export class StallQualityAdvisor {
    private stallTimes: number[] = [];
    private dismissed = false;
    private offered = false;

    constructor(private readonly now: () => number = Date.now) {}

    /**
     * Record one genuine stall. Returns true exactly once, on the stall that
     * crosses the threshold; later calls return false until `reset()`.
     */
    noteStall(): boolean {
        if (this.dismissed || this.offered) return false;
        const t = this.now();
        this.stallTimes = this.stallTimes.filter((s) => t - s < STALL_WINDOW_MS);
        this.stallTimes.push(t);
        if (this.stallTimes.length >= STALL_COUNT_THRESHOLD) {
            this.offered = true;
            return true;
        }
        return false;
    }

    /**
     * A stall that has not resolved after `LONG_STALL_MS`. Returns true when
     * the offer should be shown (once, like `noteStall`).
     */
    noteLongStall(): boolean {
        if (this.dismissed || this.offered) return false;
        this.offered = true;
        return true;
    }

    /** The viewer declined: stay quiet until `reset()`. */
    dismiss(): void {
        this.dismissed = true;
    }

    /** New item, or the quality changed: start counting from zero. */
    reset(): void {
        this.stallTimes = [];
        this.dismissed = false;
        this.offered = false;
    }
}

/**
 * The profile to offer: the highest fixed profile whose bitrate fits within
 * `STEP_DOWN_BITRATE_FACTOR` × the source bitrate and whose height does not
 * exceed the source. Falls back to the lowest-bitrate profile at or below
 * the source height when nothing fits. Returns null when the source bitrate is
 * unknown (no cap can be shown to be lower), or when the ladder offers nothing
 * below it.
 */
export function pickStepDownProfile(
    profiles: readonly TranscodingProfile[],
    sourceBitrateBps: number | null | undefined,
    sourceHeight: number | null | undefined,
): TranscodingProfile | null {
    if (!sourceBitrateBps || sourceBitrateBps <= 0) return null;
    const target = sourceBitrateBps * STEP_DOWN_BITRATE_FACTOR;
    const maxHeight = sourceHeight && sourceHeight > 0 ? sourceHeight : Number.POSITIVE_INFINITY;
    const candidates = profiles
        .filter((p) => p.maxBitrate > 0 && p.height <= maxHeight)
        .filter((p) => p.mode === undefined || p.mode === 'fixed')
        .slice()
        .sort((a, b) => b.maxBitrate - a.maxBitrate);
    if (candidates.length === 0) return null;
    const pick =
        candidates.find((p) => p.maxBitrate <= target) ?? candidates[candidates.length - 1];
    // A cap at or above the source's own bitrate changes nothing but adds a
    // transcode: the file is already as light as the ladder goes.
    if (pick.maxBitrate >= sourceBitrateBps) return null;
    return pick;
}

/** Player state the offer depends on; see `isStallOfferEligible`. */
export interface StallOfferGates {
    /** The player has started playing this item (the quality restart needs it). */
    initialized: boolean;
    qualityMode: QualityMode;
    isLive: boolean;
    inWatchParty: boolean;
    seeking: boolean;
    /** Height of the source video; 0 when unknown or audio-only. */
    videoHeight: number;
    /** The active version can be transcoded (a capped stream needs it). */
    canTranscode: boolean;
    /** Another prompt (autoplay-muted) holds the same spot on screen. */
    otherPromptOpen: boolean;
    /** The browser reports a network; an outage is not a quality problem. */
    online: boolean;
    /** The tab is hidden; a background tab stalls for its own reasons. */
    hidden: boolean;
}

/**
 * Only Original-quality VOD video qualifies: a fixed or Auto profile already
 * caps the bitrate, Live TV has its own ladder, and a watch party must not
 * restart one member's stream.
 */
export function isStallOfferEligible(g: StallOfferGates): boolean {
    return (
        g.initialized &&
        g.qualityMode === 'original' &&
        !g.isLive &&
        !g.inWatchParty &&
        !g.seeking &&
        g.videoHeight > 0 &&
        g.canTranscode &&
        !g.otherPromptOpen &&
        g.online &&
        !g.hidden
    );
}

/** What the tracker reads from the player each time it decides. */
export interface StallOfferContext {
    eligible: boolean;
    /** Item and media version; a change starts the history from zero. */
    sourceKey: string;
    /** The profile to offer, or null when nothing below the source fits. */
    pick: () => TranscodingProfile | null;
}

export interface StallOfferTimers {
    set: (fn: () => void, ms: number) => unknown;
    clear: (handle: unknown) => void;
}

const DEFAULT_TIMERS: StallOfferTimers = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Turns the player's stall events into at most one offer per source.
 *
 * - One stall counts once, however many `waiting` events it fires and
 *   whichever engine (hls.js or native) reports it: it stays open until
 *   `stallEnded()`. It counts only if it is still open after `MIN_STALL_MS`.
 * - A stall that is not eligible, or for which no lower profile exists, is
 *   not counted at all, so it cannot use up the single offer.
 * - A different item or version resets the history.
 * - The long-stall timer re-reads the player when it fires and offers only if
 *   the same stall is still open on the same source and still eligible.
 */
export class StallOfferTracker {
    private readonly advisor: StallQualityAdvisor;
    private stallOpen = false;
    private sourceKey: string | undefined;
    private countTimer: unknown = null;
    private longTimer: unknown = null;

    constructor(
        private readonly show: (profile: TranscodingProfile) => void,
        now: () => number = Date.now,
        private readonly timers: StallOfferTimers = DEFAULT_TIMERS,
    ) {
        this.advisor = new StallQualityAdvisor(now);
    }

    /** A genuine stall began (startup, seeks and grace already filtered). */
    stallStarted(read: () => StallOfferContext): void {
        const ctx = read();
        this.syncSource(ctx.sourceKey);
        if (this.stallOpen) return;
        if (!ctx.eligible) return;
        // Nothing to offer: do not count, so the single offer is not used up.
        if (!ctx.pick()) return;
        this.stallOpen = true;
        const key = ctx.sourceKey;
        // Re-read the player when a timer fires: the source, the quality or a
        // watch party may have changed while the stall was open.
        const current = (): TranscodingProfile | null => {
            if (!this.stallOpen) return null;
            const later = read();
            if (later.sourceKey !== key || !later.eligible) return null;
            return later.pick();
        };
        this.countTimer = this.timers.set(() => {
            this.countTimer = null;
            const latest = current();
            if (latest && this.advisor.noteStall()) this.show(latest);
        }, MIN_STALL_MS);
        this.longTimer = this.timers.set(() => {
            this.longTimer = null;
            const latest = current();
            if (latest && this.advisor.noteLongStall()) this.show(latest);
        }, LONG_STALL_MS);
    }

    /** Playback resumed (or the player stopped): the open stall is over. */
    stallEnded(): void {
        this.stallOpen = false;
        if (this.countTimer !== null) {
            this.timers.clear(this.countTimer);
            this.countTimer = null;
        }
        if (this.longTimer !== null) {
            this.timers.clear(this.longTimer);
            this.longTimer = null;
        }
    }

    /** The viewer declined: quiet for this source. */
    dismiss(): void {
        this.advisor.dismiss();
    }

    /** The quality changed or the player was torn down: start from zero. */
    reset(): void {
        this.stallEnded();
        this.advisor.reset();
        this.sourceKey = undefined;
    }

    private syncSource(key: string): void {
        if (key === this.sourceKey) return;
        this.stallEnded();
        this.advisor.reset();
        this.sourceKey = key;
    }
}

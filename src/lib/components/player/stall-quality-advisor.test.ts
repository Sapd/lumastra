// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { DEFAULT_TRANSCODING_PROFILES, ORIGINAL_PROFILE, AUTO_PROFILE } from '$lib/types/playback';
import type { TranscodingProfile } from '$lib/types/playback';
import {
    StallQualityAdvisor,
    StallOfferTracker,
    isStallOfferEligible,
    pickStepDownProfile,
    LONG_STALL_MS,
    MIN_STALL_MS,
    STALL_WINDOW_MS,
    type StallOfferContext,
    type StallOfferGates,
    type StallOfferTimers,
} from './stall-quality-advisor';

function clock(start = 1_000_000): { now: () => number; advance: (ms: number) => void } {
    let t = start;
    return { now: () => t, advance: (ms) => (t += ms) };
}

describe('StallQualityAdvisor', () => {
    it('stays quiet after a single stall', () => {
        const c = clock();
        const a = new StallQualityAdvisor(c.now);
        expect(a.noteStall()).toBe(false);
    });

    it('offers on the second stall inside the window, once', () => {
        const c = clock();
        const a = new StallQualityAdvisor(c.now);
        a.noteStall();
        c.advance(60_000);
        expect(a.noteStall()).toBe(true);
        c.advance(10_000);
        expect(a.noteStall()).toBe(false);
    });

    it('does not count a stall that fell out of the window', () => {
        const c = clock();
        const a = new StallQualityAdvisor(c.now);
        a.noteStall();
        c.advance(STALL_WINDOW_MS + 1);
        expect(a.noteStall()).toBe(false);
    });

    it('offers on a long stall without a second one', () => {
        const a = new StallQualityAdvisor(clock().now);
        expect(a.noteLongStall()).toBe(true);
        expect(a.noteLongStall()).toBe(false);
        expect(a.noteStall()).toBe(false);
    });

    it('stays quiet after a dismiss until reset', () => {
        const c = clock();
        const a = new StallQualityAdvisor(c.now);
        a.dismiss();
        a.noteStall();
        expect(a.noteStall()).toBe(false);
        expect(a.noteLongStall()).toBe(false);
        a.reset();
        a.noteStall();
        expect(a.noteStall()).toBe(true);
    });
});

describe('pickStepDownProfile', () => {
    const ladder = DEFAULT_TRANSCODING_PROFILES as readonly TranscodingProfile[];

    it('picks 720p 4 Mbps for a 6.7 Mbit/s 1080p source (prod case 2026-12-13)', () => {
        expect(pickStepDownProfile(ladder, 6_663_000, 800)?.maxBitrate).toBe(4_000_000);
    });

    it('never picks a profile taller than the source', () => {
        const p = pickStepDownProfile(ladder, 40_000_000, 480);
        expect(p?.height).toBeLessThanOrEqual(480);
    });

    it('steps a high-bitrate 4K source down to a 1080p rung', () => {
        expect(pickStepDownProfile(ladder, 60_000_000, 2160)?.maxBitrate).toBe(20_000_000);
    });

    it('offers nothing when the source bitrate is unknown', () => {
        // No cap can be shown to be lower than a file of unknown bitrate.
        expect(pickStepDownProfile(ladder, undefined, 1080)).toBeNull();
        expect(pickStepDownProfile(ladder, 0, 1080)).toBeNull();
    });

    it('takes the lowest rung when nothing fits under the target', () => {
        expect(pickStepDownProfile(ladder, 700_000, 360)?.maxBitrate).toBe(500_000);
    });

    it('offers nothing when even the lowest rung is not below the source', () => {
        expect(pickStepDownProfile(ladder, 300_000, 1080)).toBeNull();
    });

    it('ignores Original and Auto entries', () => {
        expect(pickStepDownProfile([ORIGINAL_PROFILE, AUTO_PROFILE], 6_000_000, 1080)).toBeNull();
        // The mode filter, not a zero bitrate, must exclude them.
        const autoWithCap = { ...AUTO_PROFILE, maxBitrate: 6_000_000, height: 1080 };
        expect(pickStepDownProfile([autoWithCap], 20_000_000, 1080)).toBeNull();
    });
});

const ELIGIBLE: StallOfferGates = {
    initialized: true,
    qualityMode: 'original',
    isLive: false,
    inWatchParty: false,
    seeking: false,
    videoHeight: 800,
    canTranscode: true,
    otherPromptOpen: false,
    online: true,
    hidden: false,
};

describe('isStallOfferEligible', () => {
    it('accepts Original VOD video with every gate open', () => {
        expect(isStallOfferEligible(ELIGIBLE)).toBe(true);
    });

    it.each<[string, Partial<StallOfferGates>]>([
        ['player not initialized', { initialized: false }],
        ['fixed quality', { qualityMode: 'fixed' }],
        ['auto quality', { qualityMode: 'auto' }],
        ['audio only', { qualityMode: 'audio-only' }],
        ['Live TV', { isLive: true }],
        ['watch party', { inWatchParty: true }],
        ['seeking', { seeking: true }],
        ['no video', { videoHeight: 0 }],
        ['no transcode available', { canTranscode: false }],
        ['autoplay prompt open', { otherPromptOpen: true }],
        ['offline', { online: false }],
        ['hidden tab', { hidden: true }],
    ])('rejects: %s', (_name, change) => {
        expect(isStallOfferEligible({ ...ELIGIBLE, ...change })).toBe(false);
    });
});

/** Manual timers driven by the same fake clock. */
function fakeTimers(c: ReturnType<typeof clock>): StallOfferTimers & { run: (ms: number) => void } {
    let pending: { at: number; fn: () => void; id: number }[] = [];
    let next = 1;
    return {
        set: (fn, ms) => {
            const id = next++;
            pending.push({ at: c.now() + ms, fn, id });
            return id;
        },
        clear: (handle) => {
            pending = pending.filter((t) => t.id !== handle);
        },
        run: (ms) => {
            const end = c.now() + ms;
            for (;;) {
                const due = pending.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
                if (!due) break;
                pending = pending.filter((t) => t !== due);
                c.advance(due.at - c.now());
                due.fn();
            }
            c.advance(end - c.now());
        },
    };
}

describe('StallOfferTracker', () => {
    const rung = DEFAULT_TRANSCODING_PROFILES.find((p) => p.maxBitrate === 4_000_000)!;

    function setup(): {
        tracker: StallOfferTracker;
        shown: TranscodingProfile[];
        run: (ms: number) => void;
        ctx: { eligible: boolean; sourceKey: string; profile: TranscodingProfile | null };
        read: () => StallOfferContext;
    } {
        const c = clock();
        const timers = fakeTimers(c);
        const shown: TranscodingProfile[] = [];
        const tracker = new StallOfferTracker((p) => shown.push(p), c.now, timers);
        const ctx = {
            eligible: true,
            sourceKey: 'item-a:file-1',
            profile: rung as TranscodingProfile | null,
        };
        const read = (): StallOfferContext => ({
            eligible: ctx.eligible,
            sourceKey: ctx.sourceKey,
            pick: () => ctx.profile,
        });
        return { tracker, shown, run: timers.run, ctx, read };
    }

    function stall(t: ReturnType<typeof setup>, ms: number): void {
        t.tracker.stallStarted(t.read);
        t.run(ms);
        t.tracker.stallEnded();
    }

    it('offers after two stalls that each last at least MIN_STALL_MS', () => {
        const t = setup();
        stall(t, MIN_STALL_MS + 100);
        expect(t.shown).toHaveLength(0);
        t.run(30_000);
        stall(t, MIN_STALL_MS + 100);
        expect(t.shown).toEqual([rung]);
    });

    it('does not count hiccups shorter than MIN_STALL_MS', () => {
        const t = setup();
        for (let i = 0; i < 5; i++) stall(t, MIN_STALL_MS - 100);
        expect(t.shown).toHaveLength(0);
    });

    it('counts one stall once however many waiting events it fires', () => {
        const t = setup();
        t.tracker.stallStarted(t.read);
        t.run(300);
        t.tracker.stallStarted(t.read); // second waiting, hls.js and native both
        t.run(300);
        t.tracker.stallStarted(t.read);
        t.run(MIN_STALL_MS);
        t.tracker.stallEnded();
        expect(t.shown).toHaveLength(0);
    });

    it('offers during one stall that lasts LONG_STALL_MS', () => {
        const t = setup();
        t.tracker.stallStarted(t.read);
        t.run(LONG_STALL_MS + 10);
        expect(t.shown).toEqual([rung]);
    });

    it('a stall that ends before LONG_STALL_MS fires no long-stall offer', () => {
        const t = setup();
        stall(t, LONG_STALL_MS - 1000);
        t.run(LONG_STALL_MS * 2);
        expect(t.shown).toHaveLength(0);
    });

    it('does not count stalls while ineligible, so they cannot use up the offer', () => {
        const t = setup();
        t.ctx.eligible = false;
        stall(t, MIN_STALL_MS + 100);
        stall(t, MIN_STALL_MS + 100);
        expect(t.shown).toHaveLength(0);
        t.ctx.eligible = true;
        stall(t, MIN_STALL_MS + 100);
        stall(t, MIN_STALL_MS + 100);
        expect(t.shown).toHaveLength(1);
    });

    it('does not count stalls when nothing lower fits', () => {
        const t = setup();
        t.ctx.profile = null;
        stall(t, LONG_STALL_MS + 100);
        stall(t, LONG_STALL_MS + 100);
        expect(t.shown).toHaveLength(0);
        t.ctx.profile = rung;
        stall(t, MIN_STALL_MS + 100);
        stall(t, MIN_STALL_MS + 100);
        expect(t.shown).toHaveLength(1);
    });

    it('withholds the offer when eligibility lapses during the stall', () => {
        const t = setup();
        stall(t, MIN_STALL_MS + 100);
        t.tracker.stallStarted(t.read);
        t.ctx.eligible = false; // joined a watch party mid-stall
        t.run(LONG_STALL_MS + 10);
        expect(t.shown).toHaveLength(0);
    });

    it('a new source starts from zero and drops the old stall', () => {
        const t = setup();
        stall(t, MIN_STALL_MS + 100);
        t.tracker.stallStarted(t.read);
        t.ctx.sourceKey = 'item-b:file-9'; // next episode while stalled
        t.run(LONG_STALL_MS + 10);
        expect(t.shown).toHaveLength(0);
        t.tracker.stallStarted(t.read); // first stall on item B
        t.run(MIN_STALL_MS + 100);
        t.tracker.stallEnded();
        expect(t.shown).toHaveLength(0);
    });

    it('stays quiet after dismiss until reset', () => {
        const t = setup();
        stall(t, MIN_STALL_MS + 100);
        stall(t, MIN_STALL_MS + 100);
        expect(t.shown).toHaveLength(1);
        t.tracker.dismiss();
        stall(t, LONG_STALL_MS + 100);
        stall(t, MIN_STALL_MS + 100);
        expect(t.shown).toHaveLength(1);
        t.tracker.reset();
        stall(t, MIN_STALL_MS + 100);
        stall(t, MIN_STALL_MS + 100);
        expect(t.shown).toHaveLength(2);
    });

    it('reset cancels a pending long-stall offer', () => {
        const t = setup();
        t.tracker.stallStarted(t.read);
        t.run(2000);
        t.tracker.reset();
        t.run(LONG_STALL_MS);
        expect(t.shown).toHaveLength(0);
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Motion for the homepage assistant modal: opened from the slot, it grows out
 * of the slot's rect and shrinks back into it; opened from anywhere else (a
 * hero button, the `/` shortcut, a link) it scales and fades in from the
 * center. Only `clip-path`, `transform` and `opacity`
 * change, so text and cards are never scaled and nothing re-lays out.
 *
 * These are Svelte transition functions (`in:` / `out:`); Svelte samples the
 * returned `css` into keyframes, so no timer is involved and the node stays
 * mounted until the animation has ended.
 */
import type { TransitionConfig } from 'svelte/transition';

/** `cubic-bezier(x1, y1, x2, y2)` as a function of time, like CSS. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;
    const sampleX = (s: number): number => ((ax * s + bx) * s + cx) * s;
    const sampleY = (s: number): number => ((ay * s + by) * s + cy) * s;
    return (t: number): number => {
        if (t <= 0) return 0;
        if (t >= 1) return 1;
        // Solve sampleX(s) = t by bisection; 20 steps is far below a pixel.
        let lo = 0;
        let hi = 1;
        let s = t;
        for (let i = 0; i < 20; i++) {
            const x = sampleX(s);
            if (Math.abs(x - t) < 1e-5) break;
            if (x < t) lo = s;
            else hi = s;
            s = (lo + hi) / 2;
        }
        return sampleY(s);
    };
}

export const PANEL_EASE = cubicBezier(0.2, 0, 0, 1);

export const OPEN_MS = 220;
export const CLOSE_MS = 160;
export const SHEET_OPEN_MS = 240;
export const SHEET_CLOSE_MS = 200;
export const REDUCED_MS = 120;
/** The input sliding between the top and the bottom of the panel. */
export const COMPOSER_MOVE_MS = 240;
export const BACKDROP_IN_MS = 180;
export const BACKDROP_OUT_MS = 160;

export function prefersReducedMotion(): boolean {
    return (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
}

export interface PanelMotionParams {
    /** The slot the panel grows out of and shrinks back into; null: from the center. */
    slot: HTMLElement | null;
}

/** Under this width (px) the modal is a full-screen sheet. */
export const PHONE_MAX_WIDTH = 640;
/** The size a centered panel starts from (and returns to), relative to its own. */
export const CENTER_SCALE_FROM = 0.96;

function build(node: Element, params: PanelMotionParams, opening: boolean): TransitionConfig {
    const pointer = opening ? '' : 'pointer-events: none;';
    if (prefersReducedMotion()) {
        return {
            duration: REDUCED_MS,
            easing: (t) => t,
            css: (t) => `opacity: ${t}; pointer-events: ${opening ? 'auto' : 'none'};`,
        };
    }
    if (!params.slot) {
        const phone = typeof window !== 'undefined' && window.innerWidth < PHONE_MAX_WIDTH;
        return {
            duration: opening ? OPEN_MS : CLOSE_MS,
            easing: PANEL_EASE,
            css: (t, u) =>
                phone
                    ? `transform: translateY(${(24 * u).toFixed(2)}px); opacity: ${t}; ${pointer}`
                    : `transform: scale(${(1 - (1 - CENTER_SCALE_FROM) * u).toFixed(4)}); opacity: ${t}; ${pointer}`,
        };
    }
    const panel = node.getBoundingClientRect();
    const from = params.slot.getBoundingClientRect();

    if (window.innerWidth < PHONE_MAX_WIDTH) {
        // The sheet slides up from the slot's position and leaves downward.
        const offset = opening ? from.top - panel.top : panel.height;
        return {
            duration: opening ? SHEET_OPEN_MS : SHEET_CLOSE_MS,
            easing: PANEL_EASE,
            css: (_t, u) => `transform: translateY(${(offset * u).toFixed(2)}px); ${pointer}`,
        };
    }

    const top = from.top - panel.top;
    const left = from.left - panel.left;
    const right = panel.right - from.right;
    const bottom = panel.bottom - from.bottom;
    return {
        duration: opening ? OPEN_MS : CLOSE_MS,
        easing: PANEL_EASE,
        css: (t, u) =>
            `clip-path: inset(${(top * u).toFixed(2)}px ${(right * u).toFixed(2)}px ${(bottom * u).toFixed(2)}px ${(left * u).toFixed(2)}px round ${(12 + 4 * t).toFixed(2)}px); ${pointer}`,
    };
}

export function panelIn(node: Element, params: PanelMotionParams): TransitionConfig {
    return build(node, params, true);
}

export function panelOut(node: Element, params: PanelMotionParams): TransitionConfig {
    return build(node, params, false);
}

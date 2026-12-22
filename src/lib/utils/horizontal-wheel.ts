// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Alt/Option or Shift + wheel scrolls the horizontal row under the pointer.
 *
 * Browsers scroll natively for sideways swipes and mostly for Shift, but do
 * nothing useful with Alt (Firefox on Windows and Linux even navigates
 * history). One window listener covers every row, so a new row needs no wiring.
 */

const LINE_HEIGHT_PX = 16;

/** A wheel gesture counts as over once no event arrived for this long. */
const GESTURE_IDLE_MS = 200;

let lastHorizontalWheelAt = Number.NEGATIVE_INFINITY;

/** True while the user is wheeling or swiping sideways. */
export function isRowWheelScrolling(): boolean {
    return performance.now() - lastHorizontalWheelAt < GESTURE_IDLE_MS;
}

/** Nearest ancestor (or `start` itself) that has horizontal overflow to scroll. */
export function findHorizontalScroller(start: EventTarget | null): HTMLElement | null {
    let el = start instanceof Element ? start : null;
    // The page's own scroller is not a row: `overflow-y: auto` makes its
    // overflow-x compute to auto too, so a stray overflow would trap the wheel.
    while (el && el !== document.body && !el.classList.contains('main-content')) {
        if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1) {
            const { overflowX } = getComputedStyle(el);
            if (overflowX === 'auto' || overflowX === 'scroll') return el;
        }
        el = el.parentElement;
    }
    return null;
}

/** Whether the gesture asks for horizontal movement. */
export function isHorizontalWheel(event: WheelEvent): boolean {
    if (event.ctrlKey || event.metaKey) return false; // pinch / browser zoom
    return event.altKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY);
}

/**
 * Scroll the row containing `from` by the wheel's dominant axis. Returns false,
 * leaving the event alone, when `from` is not inside a scrollable row. At the
 * row's end the event is still consumed, so the page does not start moving.
 */
export function scrollRowByWheel(event: WheelEvent, from: EventTarget | null): boolean {
    const row = findHorizontalScroller(from);
    if (!row) return false;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? LINE_HEIGHT_PX
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
              ? row.clientWidth
              : 1;
    event.preventDefault();
    lastHorizontalWheelAt = performance.now();
    // 'instant': a CSS smooth-scroll row would restart its animation per event.
    row.scrollBy({ left: delta * unit, behavior: 'instant' });
    return true;
}

/** Install the app-wide listener. Returns its cleanup function. */
export function enableRowWheelScroll(): () => void {
    // Bubble phase: a component that handled the wheel itself (player volume,
    // MediaCarousel) has already called preventDefault().
    const onWheel = (event: WheelEvent): void => {
        if (event.defaultPrevented || !isHorizontalWheel(event)) return;
        lastHorizontalWheelAt = performance.now();
        // Swipes, and Shift where the browser reports it as deltaX, scroll natively.
        if (event.altKey || event.deltaX === 0) scrollRowByWheel(event, event.target);
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
}

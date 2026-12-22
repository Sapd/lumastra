// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
    enableRowWheelScroll,
    isHorizontalWheel,
    isRowWheelScrolling,
    scrollRowByWheel,
} from './horizontal-wheel';

function makeRow(scrollWidth = 1000): { row: HTMLElement; card: HTMLElement } {
    const row = document.createElement('div');
    row.style.overflowX = 'auto';
    Object.defineProperty(row, 'clientWidth', { value: 300 });
    Object.defineProperty(row, 'scrollWidth', { value: scrollWidth });
    row.scrollBy = vi.fn() as unknown as typeof row.scrollBy;
    const card = document.createElement('div');
    row.append(card);
    document.body.append(row);
    return { row, card };
}

// Modifiers are defined by hand: happy-dom's WheelEvent may ignore them.
function wheel(init: Partial<WheelEvent>): WheelEvent {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true });
    const values = {
        deltaX: 0,
        deltaY: 0,
        deltaMode: 0,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        ...init,
    };
    for (const [key, value] of Object.entries(values)) {
        Object.defineProperty(event, key, { value });
    }
    return event;
}

describe('horizontal wheel', () => {
    let disable: () => void;
    beforeEach(() => {
        disable = enableRowWheelScroll();
    });
    afterEach(() => {
        disable();
        document.body.replaceChildren();
    });

    test('Alt + wheel over a card scrolls its row and not the page', () => {
        const { row, card } = makeRow();
        const event = wheel({ altKey: true, deltaY: 120 });
        card.dispatchEvent(event);
        expect(row.scrollBy).toHaveBeenCalledWith({ left: 120, behavior: 'instant' });
        expect(event.defaultPrevented).toBe(true);
    });

    test.each([
        ['plain wheel', { deltaY: 120 }],
        ['Shift + wheel reported as deltaX (native)', { shiftKey: true, deltaX: 120 }],
        ['Ctrl + Alt + wheel (zoom)', { altKey: true, ctrlKey: true, deltaY: 120 }],
    ])('leaves %s alone', (_name, init) => {
        const { row, card } = makeRow();
        const event = wheel(init);
        card.dispatchEvent(event);
        expect(row.scrollBy).not.toHaveBeenCalled();
        expect(event.defaultPrevented).toBe(false);
    });

    test('Shift + wheel reported as deltaY scrolls the row', () => {
        const { row, card } = makeRow();
        card.dispatchEvent(wheel({ shiftKey: true, deltaY: 120 }));
        expect(row.scrollBy).toHaveBeenCalledWith({ left: 120, behavior: 'instant' });
    });

    test('a native sideways swipe counts as row scrolling until it rests', () => {
        vi.useFakeTimers();
        try {
            const { card } = makeRow();
            vi.advanceTimersByTime(1000);
            expect(isRowWheelScrolling()).toBe(false);
            card.dispatchEvent(wheel({ deltaX: 30 }));
            expect(isRowWheelScrolling()).toBe(true);
            vi.advanceTimersByTime(250);
            expect(isRowWheelScrolling()).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    test('a row without overflow leaves the wheel to the page', () => {
        const { row, card } = makeRow(300);
        const event = wheel({ altKey: true, deltaY: 120 });
        card.dispatchEvent(event);
        expect(row.scrollBy).not.toHaveBeenCalled();
        expect(event.defaultPrevented).toBe(false);
    });

    test('does not scroll again when a component handled the wheel', () => {
        const { row, card } = makeRow();
        card.addEventListener('wheel', (e) => e.preventDefault());
        card.dispatchEvent(wheel({ altKey: true, deltaY: 120 }));
        expect(row.scrollBy).not.toHaveBeenCalled();
    });

    test('converts line deltas to pixels', () => {
        const { row, card } = makeRow();
        scrollRowByWheel(wheel({ altKey: true, deltaY: 3, deltaMode: 1 }), card);
        expect(row.scrollBy).toHaveBeenCalledWith({ left: 48, behavior: 'instant' });
    });

    test('recognises sideways swipes, not vertical ones', () => {
        expect(isHorizontalWheel(wheel({ deltaX: 20, deltaY: 3 }))).toBe(true);
        expect(isHorizontalWheel(wheel({ deltaX: 3, deltaY: 20 }))).toBe(false);
    });
});

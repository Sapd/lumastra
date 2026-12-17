// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dragScroll } from './drag-scroll';

function row(scrollWidth = 1000, clientWidth = 400) {
    const node = document.createElement('div');
    Object.defineProperty(node, 'scrollWidth', { value: scrollWidth });
    Object.defineProperty(node, 'clientWidth', { value: clientWidth });
    node.setPointerCapture = vi.fn();
    node.releasePointerCapture = vi.fn();
    node.hasPointerCapture = vi.fn(() => true);
    const chip = document.createElement('button');
    node.append(chip);
    document.body.append(node);
    return { node, chip };
}

const pointer = (type: string, clientX: number, pointerType = 'mouse') => {
    const event = new MouseEvent(type, { clientX, button: 0, bubbles: true }) as PointerEvent;
    Object.defineProperty(event, 'pointerId', { value: 1 });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    return event;
};

let destroy: () => void;
beforeEach(() => (document.body.innerHTML = ''));
afterEach(() => destroy?.());

describe('dragScroll', () => {
    it('scrolls by a mouse drag and swallows the click that ends it', () => {
        const { node, chip } = row();
        destroy = dragScroll(node).destroy;
        const pressed = vi.fn();
        chip.addEventListener('click', pressed);
        node.dispatchEvent(pointer('pointerdown', 300));
        node.dispatchEvent(pointer('pointermove', 200));
        node.dispatchEvent(pointer('pointerup', 200));
        expect(node.scrollLeft).toBe(100);
        chip.click();
        expect(pressed).not.toHaveBeenCalled();
        chip.click();
        expect(pressed).toHaveBeenCalledTimes(1);
    });

    it('keeps a small wobble a click', () => {
        const { node, chip } = row();
        destroy = dragScroll(node).destroy;
        const pressed = vi.fn();
        chip.addEventListener('click', pressed);
        node.dispatchEvent(pointer('pointerdown', 300));
        node.dispatchEvent(pointer('pointermove', 298));
        node.dispatchEvent(pointer('pointerup', 298));
        chip.click();
        expect(pressed).toHaveBeenCalledTimes(1);
        expect(node.scrollLeft).toBe(0);
    });

    it('leaves touch to the browser', () => {
        const { node } = row();
        destroy = dragScroll(node).destroy;
        node.dispatchEvent(pointer('pointerdown', 300, 'touch'));
        node.dispatchEvent(pointer('pointermove', 100, 'touch'));
        expect(node.scrollLeft).toBe(0);
    });

    it('turns a plain wheel into sideways scrolling and marks the edges', () => {
        const { node } = row();
        destroy = dragScroll(node).destroy;
        expect(node.hasAttribute('data-overflow-end')).toBe(true);
        expect(node.hasAttribute('data-overflow-start')).toBe(false);
        const wheel = new WheelEvent('wheel', { deltaY: 120, cancelable: true });
        node.dispatchEvent(wheel);
        expect(node.scrollLeft).toBe(120);
        expect(wheel.defaultPrevented).toBe(true);
        node.dispatchEvent(new Event('scroll'));
        expect(node.hasAttribute('data-overflow-start')).toBe(true);
    });

    it('does nothing for a row that fits', () => {
        const { node } = row(300, 400);
        destroy = dragScroll(node).destroy;
        const wheel = new WheelEvent('wheel', { deltaY: 120, cancelable: true });
        node.dispatchEvent(wheel);
        expect(wheel.defaultPrevented).toBe(false);
        expect(node.hasAttribute('data-overflow-end')).toBe(false);
    });
});

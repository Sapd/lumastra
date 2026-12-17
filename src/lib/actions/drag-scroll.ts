// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A horizontal row with a hidden scrollbar (the homepage assistant's chips)
 * scrolls by touch and trackpad, but a mouse could neither drag it nor reach
 * the chips past the edge. This action adds, for mouse pointers only:
 * - drag to scroll, and a click right after a drag does not press the chip
 *   under the pointer;
 * - a plain (vertical) wheel scrolls the row sideways while it can move;
 * - `data-overflow-start` / `data-overflow-end` on the row while more lies
 *   that way, for an edge fade in CSS.
 * Touch and pen keep the browser's own scrolling.
 *
 * @module actions/drag-scroll
 */

/** Pixels a press must move before it counts as a drag rather than a click. */
export const DRAG_THRESHOLD_PX = 5;

export function dragScroll(node: HTMLElement): { destroy: () => void } {
    let pointerId: number | null = null;
    let startX = 0;
    let startScroll = 0;
    let dragged = false;

    const markEdges = (): void => {
        const max = node.scrollWidth - node.clientWidth;
        node.toggleAttribute('data-overflow-start', node.scrollLeft > 1);
        node.toggleAttribute('data-overflow-end', max - node.scrollLeft > 1);
    };

    const onPointerDown = (event: PointerEvent): void => {
        if (event.pointerType !== 'mouse' || event.button !== 0) return;
        if (node.scrollWidth <= node.clientWidth) return;
        pointerId = event.pointerId;
        startX = event.clientX;
        startScroll = node.scrollLeft;
        dragged = false;
    };

    const onPointerMove = (event: PointerEvent): void => {
        if (event.pointerId !== pointerId) return;
        const dx = event.clientX - startX;
        if (!dragged && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
        if (!dragged) {
            dragged = true;
            node.setPointerCapture(event.pointerId);
            node.setAttribute('data-dragging', '');
        }
        node.scrollLeft = startScroll - dx;
    };

    const onPointerUp = (event: PointerEvent): void => {
        if (event.pointerId !== pointerId) return;
        pointerId = null;
        node.removeAttribute('data-dragging');
        if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId);
    };

    // The click that ends a drag is not a press on the chip under the pointer.
    const onClick = (event: MouseEvent): void => {
        if (!dragged) return;
        dragged = false;
        event.preventDefault();
        event.stopPropagation();
    };

    const onWheel = (event: WheelEvent): void => {
        // Trackpads scroll sideways themselves; a plain wheel only goes up and down.
        if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
        const max = node.scrollWidth - node.clientWidth;
        if (max <= 0) return;
        const next = Math.min(max, Math.max(0, node.scrollLeft + event.deltaY));
        // At an end, let the page scroll on.
        if (next === node.scrollLeft) return;
        event.preventDefault();
        node.scrollLeft = next;
    };

    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(markEdges);
    resize?.observe(node);
    const mutations =
        typeof MutationObserver === 'undefined' ? null : new MutationObserver(markEdges);
    mutations?.observe(node, { childList: true });

    node.addEventListener('pointerdown', onPointerDown);
    node.addEventListener('pointermove', onPointerMove);
    node.addEventListener('pointerup', onPointerUp);
    node.addEventListener('pointercancel', onPointerUp);
    node.addEventListener('click', onClick, true);
    node.addEventListener('wheel', onWheel, { passive: false });
    node.addEventListener('scroll', markEdges, { passive: true });
    markEdges();

    return {
        destroy() {
            resize?.disconnect();
            mutations?.disconnect();
            node.removeEventListener('pointerdown', onPointerDown);
            node.removeEventListener('pointermove', onPointerMove);
            node.removeEventListener('pointerup', onPointerUp);
            node.removeEventListener('pointercancel', onPointerUp);
            node.removeEventListener('click', onClick, true);
            node.removeEventListener('wheel', onWheel);
            node.removeEventListener('scroll', markEdges);
        },
    };
}

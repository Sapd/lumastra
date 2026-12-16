// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { repairRefLinks } from './dispatch.js';

const EP = 'episode:4a0291f6-9388-4ad4-9b6b-607f2c183759';
const surfaced = new Map<string, unknown>([
    ['1215:series', {}],
    [EP, {}],
]);

describe('repairRefLinks', () => {
    it('keeps a ref a tool returned', () => {
        expect(repairRefLinks('See [Californication](ref:1215:series).', surfaced)).toBe(
            'See [Californication](ref:1215:series).',
        );
    });

    it('adds the missing ref: prefix to a known ref', () => {
        expect(
            repairRefLinks('[Californication](1215:series) and [Outside](' + EP + ')', surfaced),
        ).toBe('[Californication](ref:1215:series) and [Outside](ref:' + EP + ')');
    });

    it('turns empty, invented and unknown refs into plain titles', () => {
        expect(
            repairRefLinks(
                '[Die Braut](ref:) [Solo](ref:tv:12107) [Supergirl](ref:c6e639d4_supergirl_2026) [The Great](ref) [Reacher](108978:series)',
                surfaced,
            ),
        ).toBe('Die Braut Solo Supergirl The Great Reacher');
    });

    it('leaves ordinary links alone', () => {
        const text = 'Docs: [Lumastra](https://lumastra.org) and [here](/watch/abc).';
        expect(repairRefLinks(text, surfaced)).toBe(text);
    });

    it('turns a title written as a ref into plain text (ref:Solo Leveling)', () => {
        expect(
            repairRefLinks('Top: [Solo Leveling](ref:Solo Leveling) and [42](ref:42).', new Map()),
        ).toBe('Top: Solo Leveling and 42.');
    });

    it('leaves an ordinary link with a space in its target alone', () => {
        const text = 'See [the docs](https://example.org/a b).';
        expect(repairRefLinks(text, new Map())).toBe(text);
    });
});

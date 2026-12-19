// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The "What's new in {list}?" chip follows the selected pill of the list row.
 * The server writes it for the day's pick; when another service is selected
 * the chip names that one, and for the blend (no single list to ask about) it
 * becomes the generic "What's new for me?" chip, or goes when the chips
 * already have it.
 *
 * @module components/home-assistant/box-list-chip
 */

import type { HomeChip } from '$lib/schemas/assistant-ui.js';

export const MIXED_CHOICE_ID = 'mixed';

export function followListChoice(
    chips: readonly HomeChip[],
    selected: { id: string; name: string } | null,
    mixedText: string,
): HomeChip[] {
    if (!selected) return [...chips];
    const at = chips.findIndex((c) => c.kind === 'history' && c.template === 'list_new');
    if (at < 0) return [...chips];
    if (selected.id !== MIXED_CHOICE_ID) {
        const chip = chips[at];
        if (chip.kind === 'history' && chip.title === selected.name) return [...chips];
        return chips.map((c, i) =>
            i === at
                ? ({ kind: 'history', template: 'list_new', title: selected.name } as const)
                : c,
        );
    }
    const generic: HomeChip = { kind: 'ai', text: mixedText };
    const present = chips.some((c) => c.kind === 'ai' && c.text === mixedText);
    return present
        ? chips.filter((_, i) => i !== at)
        : chips.map((c, i) => (i === at ? generic : c));
}

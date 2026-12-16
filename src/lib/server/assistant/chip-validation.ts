// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * One validator for every short suggestion the UI renders as a button:
 * homepage chips written by the model, and `suggest_followups`.
 *
 * A chip becomes the user's next message when clicked, so it must be plain
 * text: no link, no markup, no card reference and no tool name. Anything else
 * is dropped, never repaired.
 *
 * @module server/assistant/chip-validation
 */

import { ASSISTANT_BACKEND_NAMES, ASSISTANT_TOOL_NAMES } from '$lib/schemas/assistant-tools.js';
import { untrustedInline } from './assistant-tools/untrusted-text.js';

export const CHIP_MAX_CHARS = 60;

// Only snake_case names: they cannot be ordinary words. "play" and "navigate"
// are tool names too, and "Play something funny" is a perfectly good chip.
const TOOL_NAMES: readonly string[] = [
    ...Object.values(ASSISTANT_TOOL_NAMES),
    ...Object.values(ASSISTANT_BACKEND_NAMES),
].filter((name) => name.includes('_'));
const TOOL_NAME_RE = new RegExp(
    `(^|[^a-z0-9_])(${TOOL_NAMES.map((n) => n.replace(/[^a-z0-9_]/gi, '')).join('|')})([^a-z0-9_]|$)`,
    'i',
);
const LINK_RE = /https?:|www\.|:\/\/|ref:/i;
const MARKUP_RE = /[<>`[\]{}]/;

/** The cleaned chip, or null when it must not be shown. */
export function validateChipText(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    // Control characters and line breaks collapse to spaces. The length is
    // checked on the cleaned text and never cut: half a sentence is not a chip.
    const text = untrustedInline(raw, 10_000);
    if (text.length === 0 || text.length > CHIP_MAX_CHARS) return null;
    if (LINK_RE.test(text) || MARKUP_RE.test(text)) return null;
    if (TOOL_NAME_RE.test(text)) return null;
    return text;
}

/** Valid, distinct chips in their given order, at most `max`. */
export function validateChips(raw: unknown, max: number): string[] {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
        const chip = validateChipText(entry);
        if (!chip) continue;
        const key = chip.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(chip);
        if (out.length >= max) break;
    }
    return out;
}

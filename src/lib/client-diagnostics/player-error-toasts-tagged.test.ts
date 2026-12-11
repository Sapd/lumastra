// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Every error toast the video player shows names a `diagnosticKey`.
 *
 * The toast text is never sent to Admin → Client diagnostics (it can carry
 * titles), so an untagged toast arrives only as "Failure shown: untagged" and
 * nobody can tell which failure the viewer saw (prod 2026-12-10: a viewer on
 * hotel Wi-Fi hit two of them and the reports said nothing).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PLAYER_DIR = join(process.cwd(), 'src/lib/components/player');

function untaggedErrorToasts(source: string): string[] {
    const found: string[] = [];
    let at = source.indexOf('toasts.error(');
    while (at !== -1) {
        // The call runs to the first `;` after it: enough for every call shape here.
        const end = source.indexOf(';', at);
        const call = source.slice(at, end === -1 ? undefined : end);
        if (!call.includes('diagnosticKey')) {
            const line = source.slice(0, at).split('\n').length;
            found.push(`${line}: ${call.split('\n')[0]}`);
        }
        at = source.indexOf('toasts.error(', at + 1);
    }
    return found;
}

describe('player error toasts', () => {
    const files = readdirSync(PLAYER_DIR).filter(
        (f) => /\.(ts|svelte)$/.test(f) && !/\.test\.ts$/.test(f),
    );

    it('finds the player sources', () => {
        expect(files.length).toBeGreaterThan(10);
    });

    it('all carry a diagnosticKey', () => {
        const missing = files.flatMap((f) =>
            untaggedErrorToasts(readFileSync(join(PLAYER_DIR, f), 'utf8')).map((m) => `${f}:${m}`),
        );
        expect(missing).toEqual([]);
    });

    it('flags an untagged call', () => {
        expect(
            untaggedErrorToasts("toasts.error('x');\ntoasts.error('y', { diagnosticKey: 'k' });"),
        ).toEqual(["1: toasts.error('x')"]);
    });
});

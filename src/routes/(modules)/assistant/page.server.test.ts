// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, test } from 'vitest';
import { load } from './+page.server';

function run(search: string): { status: number; location: string } {
    const event = { url: new URL(`http://localhost/assistant${search}`) };
    try {
        (load as (e: unknown) => unknown)(event);
    } catch (thrown) {
        const redirect = thrown as { status: number; location: string };
        return { status: redirect.status, location: redirect.location };
    }
    throw new Error('load did not redirect');
}

describe('/assistant redirect', () => {
    test('goes to the homepage with the assistant open', () => {
        expect(run('')).toEqual({ status: 307, location: '/?assistant=1' });
    });

    test('keeps a question, encoded', () => {
        const result = run('?q=what%20is%20%26%20more');
        expect(result.status).toBe(307);
        const target = new URL(result.location, 'http://localhost');
        expect(target.pathname).toBe('/');
        expect(target.searchParams.get('assistant')).toBe('1');
        expect(target.searchParams.get('ask')).toBe('what is & more');
        // `q` would open the search overlay on the homepage instead.
        expect(target.searchParams.has('q')).toBe(false);
    });

    test('drops an empty question and other parameters', () => {
        expect(run('?q=&x=1')).toEqual({ status: 307, location: '/?assistant=1' });
    });
});

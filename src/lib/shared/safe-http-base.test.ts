// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { safeHttpBase } from './safe-http-base';

describe('safeHttpBase', () => {
    it.each([
        ['https://seerr.example.com', 'https://seerr.example.com'],
        ['  https://seerr.example.com/  ', 'https://seerr.example.com'],
        ['https://example.com/seerr//', 'https://example.com/seerr'],
        ['http://192.168.1.5:5055', 'http://192.168.1.5:5055'],
        ['/requests', '/requests'],
        ['/requests/', '/requests'],
    ])('accepts %j', (input, expected) => {
        expect(safeHttpBase(input)).toBe(expected);
    });

    it.each([
        '',
        '   ',
        '/',
        '/requests?next=1',
        '//evil.example',
        '///evil.example',
        'javascript:alert(1)',
        'data:text/html,x',
        'ftp://example.com',
        'https://user:pw@example.com',
        'https://example.com?next=1',
        'https://example.com/#frag',
        'https:\\\\evil.example',
        'https://exa mple.com',
        'not a url',
    ])('rejects %j', (input) => {
        expect(safeHttpBase(input)).toBe('');
    });

    it.each([undefined, null, 5, {}])('rejects non-string %j', (input) => {
        expect(safeHttpBase(input)).toBe('');
    });
});

describe('safeHttpBase control characters', () => {
    it('rejects an embedded control character', () => {
        expect(safeHttpBase('https://exa\u0000mple.com')).toBe('');
        expect(safeHttpBase('https://example.com/\u001fx')).toBe('');
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ PUBLIC_REQUESTURL: '' as string | undefined }));
vi.mock('$env/dynamic/public', () => ({ env }));

import { resolveRequestUrl } from './request-url';

beforeEach(() => {
    env.PUBLIC_REQUESTURL = '';
});

describe('resolveRequestUrl', () => {
    it('prefers the layout value over the public env', () => {
        env.PUBLIC_REQUESTURL = 'https://env.example.test';
        expect(resolveRequestUrl({ requestUrl: 'https://layout.example.test/' })).toBe(
            'https://layout.example.test',
        );
    });

    it('falls back to the public env without layout data', () => {
        env.PUBLIC_REQUESTURL = 'https://env.example.test/';
        expect(resolveRequestUrl(undefined)).toBe('https://env.example.test');
        expect(resolveRequestUrl({ requestUrl: '' })).toBe('https://env.example.test');
    });

    it('is empty when neither is set', () => {
        expect(resolveRequestUrl({})).toBe('');
        expect(resolveRequestUrl(null)).toBe('');
        env.PUBLIC_REQUESTURL = undefined;
        expect(resolveRequestUrl({ requestUrl: '' })).toBe('');
    });

    it.each(['//evil.example', 'javascript:alert(1)'])(
        'ignores the unsafe value %j from either source',
        (value) => {
            env.PUBLIC_REQUESTURL = value;
            expect(resolveRequestUrl({ requestUrl: value })).toBe('');
        },
    );

    it('skips an unsafe layout value and uses a safe env one', () => {
        env.PUBLIC_REQUESTURL = 'https://env.example.test';
        expect(resolveRequestUrl({ requestUrl: '//evil.example' })).toBe(
            'https://env.example.test',
        );
    });
});

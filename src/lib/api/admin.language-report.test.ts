// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: false, dev: false }));
const monitoredFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/auth-monitor.js', () => ({ monitoredFetch, handleAuthExpiration: vi.fn() }));
vi.mock('./contract-reporter.js', () => ({ reportApiContractMismatch: vi.fn() }));
vi.mock('$lib/client-diagnostics/web-reporter.js', () => ({ reportApiFailure: vi.fn() }));

const { getLanguageReport } = await import('./admin.js');

beforeEach(() => {
    monitoredFetch.mockReset();
    monitoredFetch.mockImplementation(
        async () =>
            new Response(
                JSON.stringify({
                    generatedAt: '2026-12-16T10:00:00.000Z',
                    total: 0,
                    offset: 0,
                    limit: 50,
                    rows: [],
                    titlesChecked: 0,
                    titlesNotCheckedYet: 0,
                    titlesOriginalUnknown: 0,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
    );
});

describe('getLanguageReport', () => {
    it('sends the filters and paging as query parameters', async () => {
        await getLanguageReport({ kind: 'audio', type: 'tv', offset: 50, limit: 50 });
        const url = new URL(monitoredFetch.mock.calls[0][0] as string, 'http://localhost');
        expect(url.pathname).toBe('/api/admin/language-report');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            kind: 'audio',
            type: 'tv',
            offset: '50',
            limit: '50',
        });
    });

    it('adds refresh=1 only when asked', async () => {
        await getLanguageReport({ kind: 'both', type: 'all', offset: 0, limit: 50, refresh: true });
        const url = new URL(monitoredFetch.mock.calls[0][0] as string, 'http://localhost');
        expect(url.searchParams.get('refresh')).toBe('1');
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Approve and decline must reach the server as a JSON POST: a body-less or
 * form-typed POST is what the origin guard treats as forgeable.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: false, dev: false }));
const monitoredFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/auth-monitor.js', () => ({ monitoredFetch, handleAuthExpiration: vi.fn() }));
vi.mock('./contract-reporter.js', () => ({ reportApiContractMismatch: vi.fn() }));
vi.mock('$lib/client-diagnostics/web-reporter.js', () => ({ reportApiFailure: vi.fn() }));

const { decideArrRequest } = await import('./admin.js');

beforeEach(() => {
    monitoredFetch.mockReset();
    monitoredFetch.mockImplementation(
        async () =>
            new Response(JSON.stringify({ id: 12, status: 'approved' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
    );
});

describe('decideArrRequest', () => {
    it.each(['approve', 'decline'] as const)('POSTs %s as JSON with body {}', async (decision) => {
        await decideArrRequest(12, decision);
        const [url, init] = monitoredFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toContain(`/api/admin/arr-requests/12/${decision}`);
        expect(init.method).toBe('POST');
        expect(init.body).toBe('{}');
        expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    });
});

describe('decideArrRequest with options', () => {
    it('sends the chosen options in the approve body', async () => {
        await decideArrRequest(12, 'approve', { seasons: [1], profileId: 3, serverId: 2 });
        const [, init] = monitoredFetch.mock.calls[0] as [string, RequestInit];
        expect(JSON.parse(init.body as string)).toEqual({ seasons: [1], profileId: 3, serverId: 2 });
    });

    it('POSTs retry with an empty JSON body', async () => {
        await decideArrRequest(12, 'retry');
        const [url, init] = monitoredFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toContain('/api/admin/arr-requests/12/retry');
        expect(init.body).toBe('{}');
    });
});

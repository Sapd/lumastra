// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `getQualityProfiles` (read-only, for the admin title modal) must never reject:
 * an unconfigured, unreachable or misbehaving service yields []. `getOrThrow`
 * is the opposite on purpose: it tells an outage from "no such entry".
 */

import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { RadarrClient, SonarrClient } from './sonarr.js';

let server: http.Server | undefined;

async function serve(handler: http.RequestListener): Promise<string> {
    server = http.createServer(handler);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
});

const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

describe('getQualityProfiles', () => {
    it('returns [] for an unconfigured client without any request', async () => {
        expect(await new SonarrClient('', '').getQualityProfiles()).toEqual([]);
        expect(await new RadarrClient('http://127.0.0.1:1', '').getQualityProfiles()).toEqual([]);
    });

    it('maps the profile array and sends the API key as a header only', async () => {
        let seenKey: string | undefined;
        let seenUrl = '';
        const url = await serve((req, res) => {
            seenKey = req.headers['x-api-key'] as string;
            seenUrl = req.url ?? '';
            json(res, 200, [
                { id: 1, name: 'Any', cutoff: 1 },
                { id: 4, name: 'HD-1080p', cutoff: 7 },
            ]);
        });
        const profiles = await new RadarrClient(url, 'secret-key').getQualityProfiles();
        expect(profiles.map((p) => [p.id, p.name])).toEqual([
            [1, 'Any'],
            [4, 'HD-1080p'],
        ]);
        expect(seenUrl).toBe('/api/v3/qualityprofile');
        expect(seenKey).toBe('secret-key');
        expect(seenUrl).not.toContain('secret-key');
    });

    it('returns [] when the answer is not an array', async () => {
        const url = await serve((_req, res) => json(res, 200, { message: 'nope' }));
        expect(await new SonarrClient(url, 'k').getQualityProfiles()).toEqual([]);
    });

    it('returns [] and does not reject when the service errors', async () => {
        const url = await serve((_req, res) => json(res, 401, { error: 'Unauthorized' }));
        await expect(new SonarrClient(url, 'k').getQualityProfiles()).resolves.toEqual([]);
    });

    it('returns [] and does not reject when the service is unreachable', async () => {
        const url = await serve((_req, res) => res.end());
        await new Promise<void>((resolve) => server!.close(() => resolve()));
        server = undefined;
        await expect(new RadarrClient(url, 'k').getQualityProfiles()).resolves.toEqual([]);
    });
});

describe('getOrThrow', () => {
    it('returns the parsed body', async () => {
        const url = await serve((_req, res) => json(res, 200, [{ id: 1 }]));
        expect(await new SonarrClient(url, 'k').getOrThrow('/api/v3/series')).toEqual([{ id: 1 }]);
    });

    it('rejects when unconfigured', async () => {
        await expect(new SonarrClient('', '').getOrThrow('/api/v3/series')).rejects.toThrow(
            /not configured/,
        );
    });

    it('rejects on an error status instead of folding it into an empty result', async () => {
        const url = await serve((_req, res) => json(res, 401, { error: 'Unauthorized' }));
        await expect(new SonarrClient(url, 'k').getOrThrow('/api/v3/series')).rejects.toThrow();
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';

const FEED = '11111111-2222-4333-8444-555555555555';

const { proxy, spawn } = vi.hoisted(() => ({
    proxy: {
        getProxyStatus: vi.fn(),
        proxyHlsSegment: vi.fn(),
        joinChannel: vi.fn(),
        heartbeat: vi.fn(),
    },
    spawn: vi.fn(),
}));

vi.mock('./stream-proxy-client.js', () => ({ getStreamProxyClient: () => proxy }));
vi.mock('$lib/server/utils/ffmpeg-spawn.js', () => ({ spawnFFmpegSafely: spawn }));

import { writeFile } from 'node:fs/promises';
import { clearLiveTvFrameCache, getLiveTvFrame, newestSegmentName } from './live-frame.service.js';

function status(channel: Record<string, unknown> | null) {
    return {
        healthy: true,
        channels: channel ? [{ channelId: FEED, segmentCount: 4, ...channel }] : [],
    };
}

const PLAYLIST = '#EXTM3U\n#EXTINF:4,\nsegment-7.ts\n#EXTINF:4,\nsegment-8.ts\n';

beforeEach(() => {
    clearLiveTvFrameCache();
    vi.clearAllMocks();
    proxy.proxyHlsSegment.mockImplementation(async (_id: string, name: string) =>
        name === 'playlist.m3u8'
            ? new Response(PLAYLIST)
            : new Response(new Uint8Array([0x47, 1, 2, 3])),
    );
    spawn.mockImplementation(async ({ args }: { args: string[] }) => {
        await writeFile(args[args.length - 1], Buffer.from('jpeg-bytes'));
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false, sizeExceeded: false };
    });
});

describe('newestSegmentName', () => {
    it('returns the last segment of the playlist', () => {
        expect(newestSegmentName(PLAYLIST)).toBe('segment-8.ts');
        expect(newestSegmentName('#EXTM3U\r\nsegment-3.ts?x=1\r\n')).toBe('segment-3.ts');
    });

    it('rejects anything that is not an ingest segment name', () => {
        expect(newestSegmentName('#EXTM3U\n../../etc/passwd\n')).toBeNull();
        expect(newestSegmentName('#EXTM3U\n')).toBeNull();
    });
});

describe('getLiveTvFrame', () => {
    it('decodes the newest segment of a streaming feed, as mpegts, without joining', async () => {
        proxy.getProxyStatus.mockResolvedValue(status({ probeResult: { videoCodec: 'h264' } }));

        const jpeg = await getLiveTvFrame(FEED);

        expect(jpeg?.toString()).toBe('jpeg-bytes');
        expect(proxy.proxyHlsSegment).toHaveBeenCalledWith(FEED, 'segment-8.ts', expect.anything());
        const args = spawn.mock.calls[0][0].args as string[];
        expect(args[args.indexOf('-i') - 1]).toBe('mpegts');
        expect(proxy.joinChannel).not.toHaveBeenCalled();
        expect(proxy.heartbeat).not.toHaveBeenCalled();
    });

    it.each([
        ['not streaming', null],
        ['terminal', { terminal: true }],
        ['no segments yet', { segmentCount: 0 }],
        ['audio only', { probeResult: { videoCodec: null } }],
    ])('returns null and never decodes when the feed is %s', async (_label, channel) => {
        proxy.getProxyStatus.mockResolvedValue(status(channel));
        expect(await getLiveTvFrame(FEED)).toBeNull();
        expect(spawn).not.toHaveBeenCalled();
    });

    it('returns null when ffmpeg fails', async () => {
        proxy.getProxyStatus.mockResolvedValue(status({}));
        spawn.mockResolvedValue({
            exitCode: 1,
            stdout: '',
            stderr: 'bad',
            timedOut: false,
            sizeExceeded: false,
        });
        expect(await getLiveTvFrame(FEED)).toBeNull();
    });

    it('caches frames and misses, and runs one capture for concurrent callers', async () => {
        proxy.getProxyStatus.mockResolvedValue(status({}));
        const [a, b] = await Promise.all([getLiveTvFrame(FEED), getLiveTvFrame(FEED)]);
        expect(a?.toString()).toBe('jpeg-bytes');
        expect(b).toBe(a);
        await getLiveTvFrame(FEED.toUpperCase());
        expect(spawn).toHaveBeenCalledTimes(1);
        expect(proxy.getProxyStatus).toHaveBeenCalledTimes(1);
    });

    it('ignores ids that are not UUIDs', async () => {
        expect(await getLiveTvFrame('../x')).toBeNull();
        expect(proxy.getProxyStatus).not.toHaveBeenCalled();
    });
});

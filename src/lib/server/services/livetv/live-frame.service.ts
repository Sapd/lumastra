// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A recent still frame of a Live TV feed that is already streaming, for the
 * Active Streams card on the home page.
 *
 * Reads only from the stream proxy's ingest ring buffer: the newest MPEG-TS
 * segment is decoded to one small JPEG. Nothing here joins a channel or
 * counts as a viewer, so a frame never starts a stream, never takes a tuner
 * slot and never keeps a channel alive after its last viewer leaves.
 *
 * One ffmpeg run per feed at a time, cached for FRAME_TTL_MS; a miss (feed not
 * streaming, no video, decode failure) is cached for MISS_TTL_MS so a page full
 * of cards polling a stopped channel costs one status call, not one each.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getStreamProxyClient } from './stream-proxy-client.js';
import { spawnFFmpegSafely } from '$lib/server/utils/ffmpeg-spawn.js';
import {
    readBoundedResponseBytes,
    readBoundedResponseText,
} from '$lib/server/utils/bounded-response.js';
import { isUuid } from '$lib/server/utils/media-key-parser.js';
import { Logger } from '$lib/server/utils/logger.js';

const logger = Logger.for('LiveTV:Frame');

/** How long a decoded frame is served before the next decode. */
export const FRAME_TTL_MS = 30_000;
/** How long "no frame" is remembered. */
export const MISS_TTL_MS = 10_000;
/** Bound on cached feeds; only feeds someone is watching ever get here. */
const CACHE_MAX = 64;
/** A single ingest segment is a few seconds; anything larger is not one. */
const SEGMENT_MAX_BYTES = 32 * 1024 * 1024;
const PLAYLIST_MAX_BYTES = 256 * 1024;
const FRAME_MAX_BYTES = 2 * 1024 * 1024;
const FFMPEG_TIMEOUT_MS = 8_000;
const SEGMENT_NAME_RE = /^segment-\d+\.ts$/;

interface CacheEntry {
    jpeg: Buffer | null;
    expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<Buffer | null>>();

function remember(feedId: string, jpeg: Buffer | null): void {
    cache.delete(feedId);
    if (cache.size >= CACHE_MAX) {
        const now = Date.now();
        for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key);
        if (cache.size >= CACHE_MAX) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
        }
    }
    cache.set(feedId, { jpeg, expiresAt: Date.now() + (jpeg ? FRAME_TTL_MS : MISS_TTL_MS) });
}

/** The newest complete segment named in an ingest media playlist, or null. */
export function newestSegmentName(playlist: string): string | null {
    const lines = playlist.replace(/\r\n/g, '\n').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#')) continue;
        const name = line.split('?')[0];
        return SEGMENT_NAME_RE.test(name) ? name : null;
    }
    return null;
}

async function decodeFrame(segment: Buffer, feedId: string): Promise<Buffer | null> {
    const dir = await mkdtemp(join(tmpdir(), 'lumastra-livetv-frame-'));
    try {
        const input = join(dir, 'in.ts');
        const output = join(dir, 'frame.jpg');
        await writeFile(input, segment);
        const result = await spawnFFmpegSafely({
            args: [
                '-hide_banner',
                '-loglevel',
                'error',
                '-threads',
                '1',
                // The segment comes from an IPTV source: name the demuxer, never probe.
                '-f',
                'mpegts',
                '-i',
                input,
                '-map',
                '0:v:0',
                '-frames:v',
                '1',
                '-update',
                '1',
                '-vf',
                'scale=640:-2',
                '-q:v',
                '5',
                '-f',
                'image2',
                '-c:v',
                'mjpeg',
                '-y',
                output,
            ],
            timeout: FFMPEG_TIMEOUT_MS,
            expectFailure: true,
            context: { feedId, purpose: 'livetv-frame' },
        });
        if (result.exitCode !== 0) return null;
        const jpeg = await readFile(output).catch(() => null);
        return jpeg && jpeg.length > 0 && jpeg.length <= FRAME_MAX_BYTES ? jpeg : null;
    } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
}

async function captureFrame(feedId: string): Promise<Buffer | null> {
    const proxy = getStreamProxyClient();
    const status = await proxy.getProxyStatus(AbortSignal.timeout(2_500)).catch(() => null);
    const channel = status?.channels.find((c) => c.channelId === feedId);
    if (!channel || channel.terminal || !(channel.segmentCount && channel.segmentCount > 0)) {
        return null;
    }
    if (channel.probeResult && !channel.probeResult.videoCodec) return null;

    const playlistResponse = await proxy.proxyHlsSegment(
        feedId,
        'playlist.m3u8',
        AbortSignal.timeout(3_000),
    );
    if (!playlistResponse.ok) return null;
    const name = newestSegmentName(
        await readBoundedResponseText(playlistResponse, PLAYLIST_MAX_BYTES),
    );
    if (!name) return null;

    const segmentResponse = await proxy.proxyHlsSegment(feedId, name, AbortSignal.timeout(5_000));
    if (!segmentResponse.ok) return null;
    // An oversized body throws ResponseTooLargeError: a miss, like any capture failure.
    const segment = await readBoundedResponseBytes(segmentResponse, SEGMENT_MAX_BYTES);
    if (segment.length === 0) return null;
    return decodeFrame(segment, feedId);
}

/**
 * A JPEG of the feed as it streams now (at most FRAME_TTL_MS old), or null
 * when the feed is not streaming or has no decodable video.
 */
export async function getLiveTvFrame(feedId: string): Promise<Buffer | null> {
    if (!isUuid(feedId)) return null;
    const key = feedId.toLowerCase();
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.jpeg;

    let pending = inflight.get(key);
    if (!pending) {
        pending = captureFrame(key)
            .catch((error: unknown) => {
                logger.debug('Live TV frame capture failed', {
                    feedId: key,
                    error: error instanceof Error ? error.message : String(error),
                });
                return null;
            })
            .then((jpeg) => {
                remember(key, jpeg);
                return jpeg;
            })
            .finally(() => inflight.delete(key));
        inflight.set(key, pending);
    }
    return pending;
}

/** Test hook. */
export function clearLiveTvFrameCache(): void {
    cache.clear();
    inflight.clear();
}

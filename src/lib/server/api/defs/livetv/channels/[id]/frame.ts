// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/livetv/channels/[id]/frame.ts
 *   GET /livetv/channels/{id}/frame
 *
 * Class R — a recent JPEG still of a Live TV feed that is already streaming
 * (at most ~30 s old), for the home page's Active Streams card. 404 when the
 * feed is not streaming or has no video; the card then shows the channel art.
 *
 * Never joins the channel: reading a frame takes no viewer slot and does not
 * keep a stream alive (see live-frame.service.ts).
 *
 * Auth: feature:FEATURE_LIVETV → user, plus hasLiveTvPermission and the same
 * channel gate as opening the stream. A hidden channel answers 404 before the
 * proxy is asked.
 */

import { z } from 'zod';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { canStreamLiveTvChannel } from '$lib/server/services/livetv/channel-access.js';
import { getLiveTvFrame } from '$lib/server/services/livetv/live-frame.service.js';

const FrameQuery = z.object({
    t: z.string().optional().describe('Cache buster; ignored.'),
});

export const def = defineEndpoint({
    docs: {
        GET: {
            tags: ['Live TV'],
            summary: 'Get a recent frame of a streaming Live TV channel',
            stability: 'beta',
            visibility: 'internal',
            auth: 'bearer',
            query: FrameQuery,
            responses: {
                200: { binary: ['image/jpeg'], description: 'JPEG still, at most ~30 s old' },
                401: 'Authentication required',
                404: 'Channel not found, not streaming, or without video',
                500: 'Internal server error',
            },
        },
    },

    auth: {
        kind: 'feature',
        flag: 'FEATURE_LIVETV',
        then: { kind: 'user' },
    },
    raw: true,
    request: {
        query: FrameQuery,
        params: z.object({ id: z.string().min(1) }),
    },

    handlers: {
        GET: async (event) => {
            const { locals, params } = event;
            if (!locals.user?.hasLiveTvPermission) return ApiProblem.notFound();
            const channelId = params.id ?? '';
            if (!(await canStreamLiveTvChannel(locals, channelId))) {
                return ApiProblem.notFound('Channel not found');
            }

            const jpeg = await getLiveTvFrame(channelId);
            if (!jpeg) return ApiProblem.notFound('No frame available');

            return new Response(new Uint8Array(jpeg), {
                headers: {
                    'Content-Type': 'image/jpeg',
                    'Content-Length': String(jpeg.length),
                    'Cache-Control': 'private, max-age=30',
                },
            });
        },
    },
});

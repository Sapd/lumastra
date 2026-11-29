// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// The Live TV frame route: same channel gate as opening a stream, and a
// hidden channel or a viewer without Live TV never reaches the frame service.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { toUserId } from '$lib/shared/user-id.js';

const { mockCanStream, mockFrame } = vi.hoisted(() => ({
    mockCanStream: vi.fn(),
    mockFrame: vi.fn(),
}));

vi.mock('$lib/server/services/livetv/channel-access.js', () => ({
    canStreamLiveTvChannel: mockCanStream,
}));
vi.mock('$lib/server/services/livetv/live-frame.service.js', () => ({
    getLiveTvFrame: mockFrame,
}));
vi.mock('$lib/server/config.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('$lib/server/config.js')>();
    return {
        ...actual,
        config: new Proxy(actual.config, {
            get(target, property, receiver) {
                if (property === 'FEATURE_LIVETV') return true;
                return Reflect.get(target, property, receiver);
            },
        }),
    };
});

import { mount } from '$lib/server/api/mount.js';
import { def } from './frame.js';

const CHANNEL = '550e8400-e29b-41d4-a716-446655440000';
const mounted = mount(def, { surface: 'internal' });
const GET = mounted.GET!;

function event(hasLiveTvPermission = true): RequestEvent {
    const path = `/api/livetv/channels/${CHANNEL}/frame?t=1`;
    return {
        url: new URL(`http://localhost${path}`),
        request: new Request(`http://localhost${path}`),
        params: { id: CHANNEL },
        route: { id: '/api/livetv/channels/[id]/frame' as never },
        locals: {
            user: {
                userId: toUserId('00000000-0000-0000-0000-000000000001'),
                username: 'alice',
                groups: '',
                userGroups: [],
                hasWatchPermission: true,
                hasLiveTvPermission,
                hasRequestPermission: false,
                ownerIsAdmin: false,
                isModerator: false,
                maxAgeRating: null,
                isAgeRestricted: false,
            },
            principal: { isAdmin: false },
        },
        cookies: { get: vi.fn(), set: vi.fn() } as unknown as RequestEvent['cookies'],
        fetch: vi.fn(),
        getClientAddress: () => '127.0.0.1',
        platform: undefined,
        isDataRequest: false,
        isSubRequest: false,
        setHeaders: vi.fn(),
    } as unknown as RequestEvent;
}

beforeEach(() => {
    vi.clearAllMocks();
    mockCanStream.mockResolvedValue(true);
    mockFrame.mockResolvedValue(Buffer.from('jpeg'));
});

describe('GET /api/livetv/channels/{id}/frame', () => {
    it('serves the frame as a short-lived private JPEG', async () => {
        const response = await GET(event() as never);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('image/jpeg');
        expect(response.headers.get('cache-control')).toBe('private, max-age=30');
        expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('jpeg');
        expect(mockFrame).toHaveBeenCalledWith(CHANNEL);
    });

    it('404s a hidden channel without asking for a frame', async () => {
        mockCanStream.mockResolvedValue(false);
        const response = await GET(event() as never);
        expect(response.status).toBe(404);
        expect(mockFrame).not.toHaveBeenCalled();
    });

    it('404s a viewer without Live TV permission', async () => {
        const response = await GET(event(false) as never);
        expect(response.status).toBe(404);
        expect(mockCanStream).not.toHaveBeenCalled();
        expect(mockFrame).not.toHaveBeenCalled();
    });

    it('404s when the feed has no frame', async () => {
        mockFrame.mockResolvedValue(null);
        const response = await GET(event() as never);
        expect(response.status).toBe(404);
    });
});

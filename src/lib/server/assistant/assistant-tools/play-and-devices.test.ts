// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `play`, `list_people_and_devices` and `similar_to`.
 *
 * Example titles and device names are invented.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';

vi.mock('../../database/queries/assistant-rag.queries.js', () => ({
    searchMediaByTitle: vi.fn(),
    findRelevantMediaByVector: vi.fn(),
}));
vi.mock('../../database/queries/assistant-similar.queries.js', () => ({
    findNeighboursOfStoredVector: vi.fn(),
    findMetadataCandidates: vi.fn(),
}));
vi.mock('../pending-actions.js', () => ({ proposePendingAction: vi.fn() }));
vi.mock('../../database/queries/episode-search.queries.js', () => ({
    searchEpisodesForAssistant: vi.fn(),
}));
vi.mock('$lib/server/services/user-devices.service.js', () => ({ getUserDevices: vi.fn() }));
vi.mock('$lib/server/database/queries/device-control-grants.queries.js', () => ({
    listControllableDevices: { all: vi.fn() },
}));
vi.mock('$lib/server/services/device-presence.service.js', () => ({ getHeartbeats: vi.fn() }));
vi.mock('../../config.js', () => ({ config: { ASSISTANT_MAX_TOOL_RESULTS: 20 } }));

import {
    findRelevantMediaByVector,
    searchMediaByTitle,
} from '../../database/queries/assistant-rag.queries.js';
import { findNeighboursOfStoredVector } from '../../database/queries/assistant-similar.queries.js';
import { listControllableDevices } from '$lib/server/database/queries/device-control-grants.queries.js';
import { getHeartbeats } from '$lib/server/services/device-presence.service.js';
import { getUserDevices } from '$lib/server/services/user-devices.service.js';
import { searchEpisodesForAssistant } from '../../database/queries/episode-search.queries.js';
import { proposePendingAction } from '../pending-actions.js';
import { playArgsSchema } from '../../../schemas/assistant-merged-tools.js';
import { buildPlayTool } from './play.tool.js';
import { listPeopleAndDevicesTool } from './people-devices.tool.js';
import { similarToTool } from './similar-to.tool.js';
import { assistantTestCtx } from './test-context.js';

const film = {
    media_id: '11111111-1111-4111-8111-111111111111',
    primary_ext_id: '550',
    title: 'Paper Lantern',
    media_type: 'movie',
    release_date: '2019-01-01',
    overview: 'A quiet film about a lighthouse.',
    is_available: true,
} as AssistantMovieRow;
const body = (res: { summaryForModel: string }) => JSON.parse(res.summaryForModel);
const play = buildPlayTool({ devices: true });

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(searchMediaByTitle).mockResolvedValue([film]);
    // The source has no stored vector here: the text-embedding path is what these tests cover.
    vi.mocked(findNeighboursOfStoredVector).mockResolvedValue({ hasVector: false, rows: [] });
    vi.mocked(getUserDevices).mockResolvedValue([
        {
            deviceSessionId: 'own-tv',
            deviceName: 'Living Room TV',
            isOnline: true,
            deviceType: 'tv',
        },
        {
            deviceSessionId: 'own-phone',
            deviceName: 'Phone',
            isOnline: false,
            deviceType: 'mobile',
        },
    ] as never);
    vi.mocked(listControllableDevices.all).mockResolvedValue([
        { device_session_id: 'anna-tv', device_name: 'Bedroom TV\u0000\n', owner_username: 'anna' },
    ] as never);
    vi.mocked(getHeartbeats).mockResolvedValue(new Map() as never);
    vi.mocked(proposePendingAction).mockImplementation(async (userId, kind, payload, summary) => ({
        id: 'action-1',
        userId,
        kind,
        payload,
        summary,
        createdAt: 0,
        expiresAt: 300_000,
    }));
});

describe('play', () => {
    it('is a confirmed-class tool with a strict schema', () => {
        expect(play.writeClass).toBe('confirmed');
        expect(playArgsSchema.safeParse({ title: 'x', mediaId: film.media_id }).success).toBe(
            false,
        );
        expect(playArgsSchema.safeParse({ title: 'x', href: '/admin' }).success).toBe(false);
    });

    it('here, asked for directly: opens the player by itself', async () => {
        const res = await play.execute({ title: 'Paper Lantern' }, assistantTestCtx());
        expect(res.ui).toEqual([
            {
                type: 'client_action',
                action: 'play',
                href: `/watch/${film.media_id}`,
                title: 'Paper Lantern',
                auto: true,
            },
        ]);
        expect(body(res)).toMatchObject({ ok: true, action: 'opening_player' });
        expect(proposePendingAction).not.toHaveBeenCalled();
    });

    it('here, after a tool result entered the turn: only a button, never an automatic jump', async () => {
        const res = await play.execute(
            { title: 'Paper Lantern' },
            assistantTestCtx({ confirmRequired: true }),
        );
        expect(res.ui![0]).toMatchObject({ action: 'play', auto: false });
        expect(body(res).note).toContain('NOT started');
    });

    it('builds the link from the resolved row only', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([
            { ...film, media_id: '../../admin?x=1' } as AssistantMovieRow,
        ]);
        const res = await play.execute({ title: 'Paper Lantern' }, assistantTestCtx());
        expect((res.ui![0] as { href: string }).href).toBe('/watch/..%2F..%2Fadmin%3Fx%3D1');
    });

    it('refuses a title that is not in the library, an unknown one and an ambiguous one', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([{ ...film, is_available: false }]);
        expect(
            body(await play.execute({ title: 'Paper Lantern' }, assistantTestCtx())).reason,
        ).toBe('not_available');
        vi.mocked(searchMediaByTitle).mockResolvedValue([]);
        const missing = await play.execute({ title: 'Paper Lantern' }, assistantTestCtx());
        expect(body(missing).reason).toBe('not_found');
        expect(missing.ui).toBeUndefined();
    });

    it('on another device: proposes, sends nothing', async () => {
        const ctx = assistantTestCtx();
        const res = await play.execute({ title: 'Paper Lantern', device: 'living room tv' }, ctx);
        expect(proposePendingAction).toHaveBeenCalledWith(
            ctx.user.userId,
            'play_on_device',
            {
                deviceSessionId: 'own-tv',
                item: { mediaId: film.media_id, mediaType: 'movie', title: 'Paper Lantern' },
            },
            'Play Paper Lantern on Living Room TV',
        );
        expect(body(res)).toMatchObject({ ok: false, reason: 'awaiting_user_confirmation' });
        expect(res.ui![0]).toMatchObject({
            type: 'pending_action',
            kind: 'play_on_device',
            display: { titles: ['Paper Lantern'], device: 'Living Room TV' },
        });
    });

    it('finds a granted device by a part of its name', async () => {
        await play.execute({ title: 'Paper Lantern', device: 'bedroom' }, assistantTestCtx());
        expect(vi.mocked(proposePendingAction).mock.calls[0][2]).toMatchObject({
            deviceSessionId: 'anna-tv',
        });
    });

    it('refuses a device the user cannot control, naming only their own choices', async () => {
        const res = await play.execute(
            { title: 'Paper Lantern', device: 'someone-elses-device-id' },
            assistantTestCtx(),
        );
        expect(body(res).reason).toBe('device_not_found');
        expect(proposePendingAction).not.toHaveBeenCalled();
        expect(
            body(res)
                .devices.map((d: { name: string }) => d.name)
                .sort(),
        ).toEqual(['Bedroom TV', 'Living Room TV', 'Phone']);
    });

    it('asks when several devices match', async () => {
        const res = await play.execute(
            { title: 'Paper Lantern', device: 'tv' },
            assistantTestCtx(),
        );
        expect(body(res).reason).toBe('device_ambiguous');
        expect(proposePendingAction).not.toHaveBeenCalled();
    });

    it('offers no device branch when remote control is off', async () => {
        const res = await buildPlayTool({ devices: false }).execute(
            { title: 'Paper Lantern', device: 'Living Room TV' },
            assistantTestCtx(),
        );
        expect(body(res).reason).toBe('not_available');
        expect(getUserDevices).not.toHaveBeenCalled();
    });

    describe('one episode', () => {
        const EP = '11111111-1111-4111-8111-111111111111';
        const episodeRow = {
            id: EP,
            seriesId: 's1',
            seriesTitle: 'Office Tales',
            seasonNumber: 3,
            episodeNumber: 5,
            title: 'The Away Day',
        };
        beforeEach(() => {
            vi.mocked(searchEpisodesForAssistant).mockResolvedValue([episodeRow] as never);
        });

        it('needs a title or an episode id', () => {
            expect(playArgsSchema.safeParse({}).success).toBe(false);
            expect(playArgsSchema.safeParse({ episodeId: `episode:${EP}` }).success).toBe(true);
        });

        it('opens the player on the episode, found again through the access-scoped query', async () => {
            const ctx = assistantTestCtx();
            const res = await play.execute({ episodeId: `episode:${EP}` }, ctx);
            expect(searchEpisodesForAssistant).toHaveBeenCalledWith(
                ctx.sql,
                { episodeId: EP, userId: null, limit: 1 },
                {
                    deniedGroupIds: ctx.accessCtx.deniedGroupIds,
                    ageRating: ctx.accessCtx.ageRating,
                },
            );
            expect(res.ui).toEqual([
                {
                    type: 'client_action',
                    action: 'play',
                    href: `/watch/${EP}`,
                    title: 'Office Tales S03E05: The Away Day',
                    auto: true,
                },
            ]);
            expect(searchMediaByTitle).not.toHaveBeenCalled();
        });

        it('after a tool result: only a button', async () => {
            const res = await play.execute(
                { episodeId: EP },
                assistantTestCtx({ confirmRequired: true }),
            );
            expect(res.ui![0]).toMatchObject({ action: 'play', auto: false });
        });

        it('on another device: proposes the episode itself, sends nothing', async () => {
            const ctx = assistantTestCtx();
            const res = await play.execute({ episodeId: EP, device: 'living room tv' }, ctx);
            expect(proposePendingAction).toHaveBeenCalledWith(
                ctx.user.userId,
                'play_on_device',
                {
                    deviceSessionId: 'own-tv',
                    item: {
                        mediaId: EP,
                        mediaType: 'episode',
                        title: 'Office Tales S03E05: The Away Day',
                    },
                },
                'Play Office Tales S03E05: The Away Day on Living Room TV',
            );
            expect(body(res)).toMatchObject({ ok: false, reason: 'awaiting_user_confirmation' });
        });

        it('plays nothing for an episode that is not there or not visible, or an id that is no uuid', async () => {
            vi.mocked(searchEpisodesForAssistant).mockResolvedValue([]);
            const missing = await play.execute({ episodeId: EP }, assistantTestCtx());
            expect(body(missing).reason).toBe('not_found');
            expect(missing.ui).toBeUndefined();

            vi.mocked(searchEpisodesForAssistant).mockClear();
            const bogus = await play.execute(
                { episodeId: 'episode:../../admin?x=1-aaaaaaaaaaaaaaaaaaaa' },
                assistantTestCtx(),
            );
            expect(body(bogus).reason).toBe('not_found');
            expect(searchEpisodesForAssistant).not.toHaveBeenCalled();
            expect(bogus.ui).toBeUndefined();
        });

        it('says the title was ignored when both a title and an episode id are given', async () => {
            const res = await play.execute(
                { title: 'Paper Lantern', episodeId: EP },
                assistantTestCtx(),
            );
            expect(body(res)).toMatchObject({ ok: true, titleIgnored: true });
            expect(searchMediaByTitle).not.toHaveBeenCalled();
        });

        it('still refuses when this run may not write', async () => {
            const res = await play.execute(
                { episodeId: EP },
                assistantTestCtx({ writesAllowed: false }),
            );
            expect(body(res).reason).toBe('not_allowed');
            expect(searchEpisodesForAssistant).not.toHaveBeenCalled();
        });
    });

    it('refuses when this run may not write', async () => {
        const res = await play.execute(
            { title: 'Paper Lantern' },
            assistantTestCtx({ writesAllowed: false }),
        );
        expect(body(res).reason).toBe('not_allowed');
        expect(res.ui).toBeUndefined();
    });
});

describe('list_people_and_devices', () => {
    it('lists own and granted devices for the caller, names sanitised', async () => {
        const ctx = assistantTestCtx();
        const res = await listPeopleAndDevicesTool.execute({}, ctx);
        expect(getUserDevices).toHaveBeenCalledWith(ctx.sql, ctx.user.userId, {
            withPresence: true,
        });
        expect(listControllableDevices.all).toHaveBeenCalledWith(ctx.sql, {
            granteeUserId: String(ctx.user.userId),
        });
        const b = body(res);
        expect(b.devices).toHaveLength(3);
        const granted = b.devices.find((d: { id: string }) => d.id === 'anna-tv');
        expect(granted).toMatchObject({
            name: 'Bedroom TV',
            owner: 'anna',
            own: false,
            online: false,
        });
        expect(b.people.sort()).toEqual(['alice', 'anna']);
        expect(res.summaryForModel).not.toContain('\\u0000');
    });
});

describe('similar_to', () => {
    it('searches neighbours through the caller access boundary and leaves the source out', async () => {
        vi.mocked(findRelevantMediaByVector).mockResolvedValue([
            { ...film, similarity: 0.01 },
            {
                ...film,
                media_id: 'm2',
                primary_ext_id: '551',
                title: 'Glass Orchard',
                similarity: 0.2,
            },
            { ...film, media_id: 'm3', primary_ext_id: '552', title: 'Salt Road', similarity: 0.1 },
        ] as never);
        const embedQuery = vi.fn(async () => '[0.1]');
        const ctx = assistantTestCtx({
            embedQuery,
            accessCtx: {
                username: 'alice',
                deniedGroupIds: ['g-denied'],
                ageRating: null,
                liveTvAllowed: false,
                showUnavailableMedia: false,
            },
        });
        const res = await similarToTool.execute({ title: 'Paper Lantern', n: 5 }, ctx);

        expect(embedQuery).toHaveBeenCalledWith('Paper Lantern. A quiet film about a lighthouse.');
        const params = vi.mocked(findRelevantMediaByVector).mock.calls[0][1];
        expect(params.userId).toBe(ctx.userId);
        expect(JSON.stringify(params.access)).toContain('g-denied');
        expect(res.media!.map((m) => m.title)).toEqual(['Salt Road', 'Glass Orchard']);
        expect(body(res).similarTo).toBe('Paper Lantern');
    });

    it('refuses an unknown title without searching', async () => {
        vi.mocked(searchMediaByTitle).mockResolvedValue([]);
        const res = await similarToTool.execute({ title: 'No Such Film' }, assistantTestCtx());
        expect(body(res).reason).toBe('not_found');
        expect(findRelevantMediaByVector).not.toHaveBeenCalled();
    });

    it('clamps n to the request cap', async () => {
        vi.mocked(findRelevantMediaByVector).mockResolvedValue(
            Array.from({ length: 30 }, (_, i) => ({
                ...film,
                media_id: `m${i}`,
                primary_ext_id: String(600 + i),
                similarity: i / 100,
            })) as never,
        );
        const res = await similarToTool.execute(
            { title: 'Paper Lantern', n: 50 },
            assistantTestCtx({ maxResults: 4 }),
        );
        expect(res.media).toHaveLength(4);
    });
});

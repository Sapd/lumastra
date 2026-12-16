// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
    getPendingRequestsForReview: vi.fn(),
    getFailedRequestsForReview: vi.fn(),
    getMediaByTmdbId: vi.fn(),
    getRequestForEdit: vi.fn(),
    getServiceServers: vi.fn(),
    getServiceDetails: vi.fn(),
    getRequestSeasons: vi.fn(),
    getOriginalLanguage: vi.fn(),
    approveRequest: vi.fn(),
    approveRequestWithOptions: vi.fn(),
}));
vi.mock('$lib/server/jellyseerr.js', () => ({
    jellyseerrClient: client,
    RequestStatus: { PENDING_APPROVAL: 1, APPROVED: 2, DECLINED: 3, FAILED: 4, COMPLETED: 5 },
}));

const db = vi.hoisted(() => ({ sql: null as unknown }));
vi.mock('$lib/server/database/connection.js', () => ({ getDb: () => db.sql }));

const wishes = vi.hoisted(() => ({
    getLanguageWishes: vi.fn(),
    defaults: { audio: ['de'] as string[], subtitles: ['en'] as string[] },
}));
vi.mock('$lib/server/services/arr-language-wish.service.js', () => ({
    getLanguageWishes: wishes.getLanguageWishes,
    getWantedLanguages: () => wishes.defaults,
    wishMapKey: (k: { mediaType: string; tmdbId: number }) => `${k.mediaType}:${k.tmdbId}`,
}));

const profileLanguages = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('$lib/server/services/arr-profile-language.service.js', async (orig) => ({
    ...(await orig<typeof import('./arr-profile-language.service.js')>()),
    getOfferedProfileLanguages: profileLanguages.get,
}));

const {
    listPendingRequests,
    loadRequestOptions,
    approveRequestWithOptions,
    resetArrRequestDetailsCache,
} = await import('./arr-admin-requests.service.js');

function request(id: number, tmdbId: number, over: Record<string, unknown> = {}) {
    return {
        id,
        status: 1,
        type: 'movie',
        is4k: false,
        media: { tmdbId, mediaType: 'movie' },
        mediaInfo: { title: `T${id}`, posterPath: '/p.jpg' },
        requestedBy: { id: 9, displayName: 'Alice' },
        ...over,
    };
}

beforeEach(() => {
    Object.values(client).forEach((fn) => fn.mockReset());
    wishes.getLanguageWishes.mockReset();
    profileLanguages.get.mockReset();
    wishes.defaults = { audio: ['de'], subtitles: ['en'] };
    db.sql = {};
    resetArrRequestDetailsCache();
    client.getFailedRequestsForReview.mockResolvedValue({ requests: [], truncated: false });
});

const lang = (
    language: string | null,
    languages: string[] = language && language !== 'any' ? [language] : [],
) => ({
    language,
    languages,
});

describe('listPendingRequests: language wish', () => {
    const stored = (over: Record<string, unknown> = {}) => ({
        mediaType: 'movie',
        tmdbId: 603,
        requestId: null,
        audio: ['original', 'fr'],
        subtitles: ['de'],
        ...over,
    });

    async function rowFor(wish: unknown) {
        client.getPendingRequestsForReview.mockResolvedValue({
            requests: [request(1, 603)],
            truncated: false,
        });
        wishes.getLanguageWishes.mockResolvedValue(new Map(wish ? [['movie:603', wish]] : []));
        const out = await listPendingRequests();
        return out.ok ? out.items[0].language : undefined;
    }

    it('reads all wishes in one deduped query and shows the wish or the default', async () => {
        client.getPendingRequestsForReview.mockResolvedValue({
            requests: [request(1, 603), request(2, 604), request(3, 603)],
            truncated: false,
        });
        wishes.getLanguageWishes.mockResolvedValue(new Map([['movie:603', stored()]]));
        const out = await listPendingRequests();
        expect(wishes.getLanguageWishes).toHaveBeenCalledTimes(1);
        expect(wishes.getLanguageWishes.mock.calls[0][1]).toHaveLength(2);
        expect(out.ok && out.items[0].language).toMatchObject({
            custom: true,
            audio: ['original', 'fr'],
            subtitles: ['de'],
        });
        expect(out.ok && out.items[1].language).toEqual({
            custom: false,
            audio: ['de'],
            subtitles: ['en'],
        });
    });

    it('says who set the wish: an admin, this request, or another request', async () => {
        expect((await rowFor(stored({ adminSet: true, requestId: 1 })))?.source).toBe('admin');
        expect((await rowFor(stored({ requestId: 1 })))?.source).toBe('requester');
        expect((await rowFor(stored({ requestId: 77 })))?.source).toBe('other');
    });

    it('is custom only when audio or subtitles are named', async () => {
        expect(await rowFor(stored({ audio: [], subtitles: [] }))).toEqual({
            custom: false,
            audio: ['de'],
            subtitles: ['en'],
        });
        expect(await rowFor(stored({ audio: [], subtitles: ['fr'] }))).toMatchObject({
            custom: true,
            audio: [],
        });
    });

    it('lists the rows without a language when the wishes cannot be read', async () => {
        client.getPendingRequestsForReview.mockResolvedValue({
            requests: [request(1, 603)],
            truncated: false,
        });
        wishes.getLanguageWishes.mockRejectedValue(new Error('db down'));
        const out = await listPendingRequests();
        expect(out.ok && out.items).toHaveLength(1);
        expect(out.ok && out.items[0].language).toBeUndefined();
    });
});

describe('loadRequestOptions: profile languages', () => {
    const movie = {
        id: 5,
        status: 1,
        type: 'movie',
        is4k: false,
        serverId: 1,
        profileId: 1,
        media: { tmdbId: 603, mediaType: 'movie' },
    };
    const server = (
        id: number,
        over: Record<string, unknown> = {},
        profiles = [
            { id: 1, name: 'HD' },
            { id: 2, name: 'HD DE' },
        ],
    ) => ({
        server: {
            id,
            name: `R${id}`,
            is4k: false,
            isDefault: id === 1,
            activeProfileId: 1,
            activeDirectory: '/m',
            ...over,
        },
        profiles,
        rootFolders: [{ path: '/m' }],
    });
    const wish = (audio: string[]) =>
        wishes.getLanguageWishes.mockResolvedValue(
            new Map([['movie:603', { mediaType: 'movie', tmdbId: 603, audio, subtitles: [] }]]),
        );

    beforeEach(() => {
        client.getRequestForEdit.mockResolvedValue(movie);
        client.getServiceServers.mockResolvedValue([{ id: 1, is4k: false }]);
        client.getServiceDetails.mockResolvedValue(server(1));
        profileLanguages.get.mockResolvedValue(
            new Map([
                [1, lang('en')],
                [2, lang('de')],
            ]),
        );
    });

    it('annotates profiles and preselects the one matching the stored wish', async () => {
        wish(['de']);
        const out = await loadRequestOptions(5);
        expect(out.ok && out.options.wishLanguage).toBe('de');
        const s = out.ok ? out.options.servers[0] : null;
        expect(s?.profiles).toEqual([
            { id: 1, name: 'HD', language: 'en' },
            { id: 2, name: 'HD DE', language: 'de' },
        ]);
        expect(s?.suggestedProfileId).toBe(2);
        expect(s?.noProfileForWish).toBeUndefined();
    });

    it('does not preselect when the current profile already matches the wish', async () => {
        wish(['en']);
        const out = await loadRequestOptions(5);
        expect(out.ok && out.options.servers[0].suggestedProfileId).toBeUndefined();
    });

    it('notes a wish no profile targets, and preselects nothing', async () => {
        wish(['fr']);
        const s = (await loadRequestOptions(5)) as {
            ok: true;
            options: { servers: Array<Record<string, unknown>> };
        };
        expect(s.options.servers[0].suggestedProfileId).toBeUndefined();
        expect(s.options.servers[0].noProfileForWish).toBe(true);
    });

    it('never preselects from the server default: only a stored wish counts', async () => {
        wishes.getLanguageWishes.mockResolvedValue(new Map());
        const out = await loadRequestOptions(5);
        expect(out.ok && out.options.wishLanguage).toBeUndefined();
        expect(out.ok && out.options.servers[0].suggestedProfileId).toBeUndefined();
    });

    describe('dual language', () => {
        beforeEach(() => {
            client.getServiceDetails.mockResolvedValue(
                server(1, {}, [
                    { id: 1, name: 'HD' },
                    { id: 3, name: 'HD German DL' },
                    { id: 4, name: 'HD MULTi' },
                ]),
            );
            profileLanguages.get.mockResolvedValue(
                new Map<number, Record<string, unknown>>([
                    [1, lang('en')],
                    [3, { ...lang('de'), dualLanguage: true }],
                    [4, { ...lang('fr', ['fr', 'en']), dualLanguage: true }],
                ]),
            );
            client.getOriginalLanguage.mockReset();
        });

        it('preselects a DL profile over an English one for an English wish', async () => {
            client.getOriginalLanguage.mockResolvedValue('en');
            wish(['en']);
            const out = await loadRequestOptions(5);
            const s = out.ok ? out.options.servers[0] : null;
            expect(s?.suggestedProfileId).toBe(4);
            expect(s?.profiles[1]).toEqual({
                id: 3,
                name: 'HD German DL',
                language: 'de',
                dualLanguage: true,
            });
        });

        it('keeps German DL in place for an English wish on an English film, reading Seerr once', async () => {
            client.getRequestForEdit.mockResolvedValue({ ...movie, profileId: 3 });
            client.getOriginalLanguage.mockResolvedValue('en');
            wish(['en']);
            const out = await loadRequestOptions(5);
            expect(out.ok && out.options.servers[0].suggestedProfileId).toBeUndefined();
            await loadRequestOptions(5);
            expect(client.getOriginalLanguage).toHaveBeenCalledTimes(1);
            expect(client.getOriginalLanguage).toHaveBeenCalledWith('movie', 603);
        });

        it('moves from German DL to the DL profile with English when the film is not English', async () => {
            client.getRequestForEdit.mockResolvedValue({ ...movie, profileId: 3 });
            client.getOriginalLanguage.mockResolvedValue('ja');
            wish(['en']);
            const out = await loadRequestOptions(5);
            expect(out.ok && out.options.servers[0].suggestedProfileId).toBe(4);
        });

        it('retries a failed original-language read soon, and still preselects a DL profile', async () => {
            vi.useFakeTimers({ now: new Date('2026-12-16T12:00:00Z'), toFake: ['Date'] });
            try {
                client.getOriginalLanguage.mockResolvedValue(undefined);
                wish(['en']);
                const out = await loadRequestOptions(5);
                expect(out.ok && out.options.servers[0].suggestedProfileId).toBe(4);
                await loadRequestOptions(5);
                expect(client.getOriginalLanguage).toHaveBeenCalledTimes(1);
                vi.setSystemTime(new Date('2026-12-16T12:01:01Z'));
                await loadRequestOptions(5);
                expect(client.getOriginalLanguage).toHaveBeenCalledTimes(2);
            } finally {
                vi.useRealTimers();
            }
        });

        it('does not read the original language with one DL profile or none', async () => {
            profileLanguages.get.mockResolvedValue(
                new Map<number, Record<string, unknown>>([
                    [1, lang('en')],
                    [3, { ...lang('de'), dualLanguage: true }],
                    [4, lang('fr')],
                ]),
            );
            wish(['en']);
            const out = await loadRequestOptions(5);
            expect(out.ok && out.options.servers[0].suggestedProfileId).toBe(3);
            expect(client.getOriginalLanguage).not.toHaveBeenCalled();
        });
    });

    it('shows no annotations for a server that is not the one Lumastra reads', async () => {
        wish(['de']);
        profileLanguages.get.mockResolvedValue(null);
        const s = (
            (await loadRequestOptions(5)) as {
                ok: true;
                options: { servers: Array<{ profiles: Array<{ language?: string }> }> };
            }
        ).options.servers[0];
        expect(s.profiles.every((p) => p.language === undefined)).toBe(true);
        expect(s).not.toHaveProperty('suggestedProfileId');
    });

    it('evaluates a second server on its own default, the request only on its own server', async () => {
        wish(['de']);
        client.getServiceServers.mockResolvedValue([
            { id: 1, is4k: false },
            { id: 2, is4k: false },
        ]);
        client.getServiceDetails.mockImplementation(async (_k: string, id: number) =>
            id === 1
                ? server(1)
                : server(2, { activeProfileId: 2 }, [
                      { id: 1, name: 'HD' },
                      { id: 2, name: 'HD DE' },
                  ]),
        );
        const out = await loadRequestOptions(5);
        const [one, two] = out.ok ? out.options.servers : [];
        expect(one.suggestedProfileId).toBe(2); // request profile 1 (en) -> 2
        expect(two.suggestedProfileId).toBeUndefined(); // server 2's default is already de
    });

    it('lets the default server own a request without a serverId', async () => {
        wish(['de']);
        client.getRequestForEdit.mockResolvedValue({
            ...movie,
            serverId: undefined,
            profileId: undefined,
        });
        const out = await loadRequestOptions(5);
        expect(out.ok && out.options.servers[0].suggestedProfileId).toBe(2);
    });

    it('never annotates a 4K server that is not the only one of its kind', async () => {
        wish(['de']);
        client.getRequestForEdit.mockResolvedValue({ ...movie, is4k: true });
        client.getServiceServers.mockResolvedValue([
            { id: 1, is4k: false },
            { id: 3, is4k: true },
        ]);
        client.getServiceDetails.mockResolvedValue(server(3, { is4k: true, isDefault: true }));
        const out = await loadRequestOptions(5);
        expect(profileLanguages.get).not.toHaveBeenCalled();
        expect(out.ok && out.options.servers[0].suggestedProfileId).toBeUndefined();

        client.getServiceServers.mockResolvedValue([{ id: 3, is4k: true }]);
        await loadRequestOptions(5);
        expect(profileLanguages.get).toHaveBeenCalled();
    });

    it('preselects nothing while a server could not be read', async () => {
        wish(['de']);
        client.getServiceServers.mockResolvedValue([
            { id: 1, is4k: false },
            { id: 2, is4k: false },
        ]);
        client.getServiceDetails.mockImplementation(async (_k: string, id: number) =>
            id === 1 ? server(1) : null,
        );
        const out = await loadRequestOptions(5);
        expect(out.ok && out.options.serversIncomplete).toBe(true);
        expect(out.ok && out.options.servers[0].suggestedProfileId).toBeUndefined();
    });

    it('still loads, unannotated, when the wishes, the *arr read or the database fail', async () => {
        wishes.getLanguageWishes.mockRejectedValue(new Error('db'));
        let out = await loadRequestOptions(5);
        expect(out.ok && out.options.servers[0].suggestedProfileId).toBeUndefined();

        wish(['de']);
        profileLanguages.get.mockRejectedValue(new Error('arr down'));
        out = await loadRequestOptions(5);
        expect(out.ok).toBe(true);
        expect(out.ok && out.options.servers[0].suggestedProfileId).toBeUndefined();

        db.sql = null;
        out = await loadRequestOptions(5);
        expect(out.ok).toBe(true);
        expect(out.ok && out.options.wishLanguage).toBeUndefined();
    });

    it('approves with a chosen profile even when every annotation read rejects, reading none of them', async () => {
        wishes.getLanguageWishes.mockRejectedValue(new Error('db'));
        profileLanguages.get.mockRejectedValue(new Error('arr down'));
        client.approveRequestWithOptions.mockResolvedValue({ success: true });
        const approved = await approveRequestWithOptions(5, { serverId: 1, profileId: 2 });
        expect(approved.success).toBe(true);
        expect(client.approveRequestWithOptions).toHaveBeenCalledWith(
            5,
            expect.objectContaining({
                mediaType: 'movie',
                serverId: 1,
                profileId: 2,
                rootFolder: '/m',
            }),
        );
        expect(wishes.getLanguageWishes).not.toHaveBeenCalled();
        expect(profileLanguages.get).not.toHaveBeenCalled();
    });
});

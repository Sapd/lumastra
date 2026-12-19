// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import type { RequestEvent } from '@sveltejs/kit';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
    getTestDb,
    closeTestDb,
} from '../../../../../../../../tests/integration/setup/test-database.js';
import {
    truncateTables,
    TEST_TABLES,
} from '../../../../../../../../tests/integration/helpers/cleanup.js';
import * as connection from '$lib/server/database/connection.js';
import { MediaLifecycleService } from '$lib/server/services/media-lifecycle.service.js';
import { buildPrincipal } from '$lib/server/api/principal.js';
import { toUserId } from '$lib/shared/user-id.js';
import { PUT } from '../../../../../../../routes/api/admin/media/[id]/external-ids/+server.js';

let sql: postgres.Sql;
const mediaId = randomUUID();
const admin = buildPrincipal({
    kind: 'pat',
    userId: toUserId(randomUUID()),
    username: 'external-id-admin',
    userGroups: [],
    tokenScopes: ['admin'],
    ownerIsAdmin: true,
});

async function put(provider: string, externalId: string): Promise<Response> {
    const url = new URL(`http://localhost/api/admin/media/${mediaId}/external-ids`);
    const event = {
        url,
        params: { id: mediaId },
        request: new Request(url, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider, externalId }),
        }),
        locals: { principal: admin },
        cookies: { get: () => undefined },
    } as unknown as RequestEvent;
    return PUT!(event);
}

const afterMatched = vi.fn(async () => undefined);

beforeAll(() => {
    sql = getTestDb();
    vi.spyOn(connection, 'getDb').mockReturnValue(sql);
    vi.spyOn(MediaLifecycleService, 'afterMatched').mockImplementation(afterMatched);
});
beforeEach(async () => {
    afterMatched.mockClear();
    await truncateTables(sql, TEST_TABLES.media);
    // A series that holds the previous show's TMDB id.
    await sql`INSERT INTO media_items(id,title,media_type,status) VALUES (${mediaId},'Previous Show','tv','active')`;
    await sql`INSERT INTO external_ids(media_id,provider,external_id,media_type,source,created_at)
              VALUES (${mediaId},'tmdb','111','tv','migration', now() - interval '60 days')`;
});
afterAll(async () => {
    vi.restoreAllMocks();
    await closeTestDb();
});

it('a manual TMDB id change on a series re-syncs its metadata like an admin match', async () => {
    const response = await put('tmdb', '222');

    expect(response.status).toBe(200);
    expect(afterMatched).toHaveBeenCalledTimes(1);
    expect(afterMatched).toHaveBeenCalledWith(
        mediaId,
        'tv',
        expect.objectContaining({ enqueueMetadataSync: true, manual: true }),
        sql,
    );
});

it('does not re-sync when the id is unchanged or the provider is not TMDB', async () => {
    await put('tmdb', '111');
    await put('imdb', 'tt1234567');

    expect(afterMatched).not.toHaveBeenCalled();
});

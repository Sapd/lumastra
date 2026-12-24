// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Artwork of the rows both calendar endpoints return, catalog and Sonarr/Radarr-only. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import type { CalendarRow } from '$lib/server/database/queries/calendar.queries.js';
import type { ImageSet } from '$lib/schemas/api-image-descriptor.js';

const h = vi.hoisted(() => ({
    rows: [] as unknown[],
    images: new Map<string, unknown>(),
}));

vi.mock('$lib/server/database/connection.js', () => ({ getDb: () => ({}) }));
vi.mock('$lib/server/services/calendar-feed.service.js', () => ({
    parseCalendarRange: () => ({ ok: true, start: new Date(), end: new Date() }),
    loadCalendarFeed: async () => h.rows,
    overlayCalendarTranslations: async () => undefined,
}));
vi.mock('$lib/server/services/image-descriptor/resolver.js', () => ({
    resolveImageSets: async () => h.images,
}));

import { handleCalendarView } from './calendar-delegate.js';

const SERIES = '123e4567-e89b-42d3-a456-426614174000';

function row(over: Partial<CalendarRow> = {}): CalendarRow {
    return {
        id: null,
        title: 'Pilot',
        media_type: 'episode',
        series_name: 'Lantern Ward',
        series_id: null,
        season_number: 1,
        episode_number: 1,
        premiere_date: '2026-12-25',
        has_files: false,
        overview: null,
        year: null,
        source: 'monitored',
        source_series_id: 99,
        tmdb_id: 123,
        ...over,
    };
}

async function imagesOf(surface: 'v1' | 'internal' = 'internal'): Promise<ImageSet> {
    const event = {
        url: new URL('http://localhost/api/calendar'),
        locals: { user: { userId: 'u1', username: 'alice' } },
    } as unknown as RequestEvent;
    const response = await handleCalendarView(event, surface);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: { images: ImageSet }[] };
    return body.items[0].images;
}

describe('calendar artwork', () => {
    beforeEach(() => {
        h.images = new Map();
    });

    it('links the series poster of a Sonarr-only episode by its TMDB handle', async () => {
        h.rows = [row()];
        const { poster } = await imagesOf();
        expect(poster?.variants?.card).toMatch(
            /^\/api\/media\/tmdb:123:series\/images\/poster\?size=card/,
        );
        expect(poster?.source).toBe('series');
    });

    it('links the own poster of a Radarr-only movie, on the requested surface', async () => {
        h.rows = [row({ media_type: 'movie', season_number: null, episode_number: null })];
        const { poster } = await imagesOf('v1');
        expect(poster?.href).toMatch(/^\/api\/v1\/media\/tmdb:123:movie\/images\/poster\?/);
        expect(poster?.source).toBe('self');
    });

    it('leaves a catalog series without artwork empty', async () => {
        h.rows = [row({ series_id: SERIES })];
        expect(await imagesOf()).toEqual({});
    });
});

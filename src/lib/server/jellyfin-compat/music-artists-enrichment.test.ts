// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import type postgres from 'postgres';
import type { JellyfinBaseItemDto } from './types';
import { enrichItemsWithMusicArtists } from './music-artists-enrichment';

const TRACK_ID = '11111111-1111-4111-8111-111111111111';
const ARTIST_ID = '22222222-2222-4222-8222-222222222222';

/** A tagged-template stand-in: every query (and fragment) resolves to `rows`. */
function fakeSql(rows: unknown[]): postgres.Sql {
    return ((..._args: unknown[]) => Promise.resolve(rows)) as unknown as postgres.Sql;
}

function track(): JellyfinBaseItemDto {
    return { Id: TRACK_ID, Name: 'Song', Type: 'Audio' } as JellyfinBaseItemDto;
}

const baseRow = {
    id: TRACK_ID,
    media_type: 'track',
    album_id: null,
    album_title: null,
    album_artist_id: null,
    album_artist_title: null,
    display_artist: null,
    display_artist_id: null,
};

describe('enrichItemsWithMusicArtists', () => {
    // gernot's crash, Jellyfin for Android TV 0.19.10: an unresolved credit
    // went out as { Id: "null" } and failed the decode of the whole /Items page.
    it('never sends an ArtistItems entry without an id; the name stays in Artists', async () => {
        const item = track();
        await enrichItemsWithMusicArtists(
            fakeSql([
                {
                    ...baseRow,
                    track_artists: [
                        { id: ARTIST_ID, title: 'Known Artist' },
                        { id: null, title: 'Unmatched Feature' },
                    ],
                },
            ]),
            [item],
        );
        expect(item.Artists).toEqual(['Known Artist', 'Unmatched Feature']);
        expect(item.ArtistItems).toEqual([{ Name: 'Known Artist', Id: ARTIST_ID }]);
    });

    it('keeps all-unresolved credits as names only, not the display-artist fallback', async () => {
        const item = track();
        await enrichItemsWithMusicArtists(
            fakeSql([
                {
                    ...baseRow,
                    track_artists: [{ id: null, title: 'Unmatched' }],
                    display_artist: 'Other',
                    display_artist_id: ARTIST_ID,
                },
            ]),
            [item],
        );
        expect(item.Artists).toEqual(['Unmatched']);
        expect(item.ArtistItems).toEqual([]);
    });
});

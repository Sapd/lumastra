// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** Invented list ids and names only. */
import { describe, it, expect } from 'vitest';
import {
    findCuratedGroup,
    groupCuratedLists,
    groupSourceListIds,
    interleave,
    stripEmoji,
    stripTypeWord,
} from './curated-list-groups.js';

const DEFS = [
    { list_id: 'harbour-movies', name: '🔴 Harbour Plus Movies' },
    { list_id: 'harbour-shows', name: '🔴 Harbour Plus Shows' },
    { list_id: 'lantern-movies', name: '🟣 Lantern Films Movies' },
    { list_id: 'lantern-shows', name: '🟣 Lantern Originals Shows' },
    { list_id: 'lantern-all', name: '🟣 Lantern All' },
    { list_id: 'trending', name: '🔥 Rising Now' },
    { list_id: 'pixel-movies', name: '🎌 Pixel Features' },
];

describe('groupCuratedLists', () => {
    const groups = groupCuratedLists(DEFS);

    it('groups lists that share a stem and differ only by a movies / shows / all suffix', () => {
        expect(groups.map((g) => g.id)).toEqual(['harbour', 'lantern', 'trending', 'pixel-movies']);
        expect(groups[0].lists.map((l) => [l.id, l.kind])).toEqual([
            ['harbour-movies', 'movies'],
            ['harbour-shows', 'shows'],
        ]);
        expect(groups[1].lists.map((l) => l.kind)).toEqual(['movies', 'shows', 'all']);
    });

    it('keeps a list without a type suffix as a group of its own', () => {
        expect(groups[2]).toMatchObject({
            id: 'trending',
            lists: [{ id: 'trending', kind: 'single' }],
        });
    });

    it('labels a group by the leading words its names share, without emoji or type word', () => {
        expect(groups[0].label).toBe('Harbour Plus');
        // "Lantern Films" / "Lantern Originals" / "Lantern": the common leading part.
        expect(groups[1].label).toBe('Lantern');
    });

    it('falls back to the first cleaned name when the names share nothing', () => {
        const [group] = groupCuratedLists([
            { list_id: 'mix-movies', name: '⭐ Best Of Movies' },
            { list_id: 'mix-shows', name: '⭐ Newest Shows' },
        ]);
        expect(group.label).toBe('Best Of');
    });

    it('labels a single list with its full name minus the emoji', () => {
        expect(groups[2].label).toBe('Rising Now');
        expect(groups[3].label).toBe('Pixel Features');
        const [one] = groupCuratedLists([{ list_id: 'dawn-movies', name: '🌅 Dawn Movies' }]);
        expect(one.label).toBe('Dawn Movies');
    });

    it('does not repeat a list the definitions name twice', () => {
        const [group] = groupCuratedLists([
            { list_id: 'a-movies', name: 'Aa Movies' },
            { list_id: 'a-movies', name: 'Aa Movies' },
        ]);
        expect(group.lists).toHaveLength(1);
    });
});

describe('group ids are unique', () => {
    const defs = [
        { list_id: 'north-anime', name: '🎌 North Anime' },
        { list_id: 'north-anime-movies', name: '🎌 North Anime Movies' },
        { list_id: 'harbour-movies', name: 'Harbour Plus Movies' },
        { list_id: 'harbour-shows', name: 'Harbour Plus Shows' },
        { list_id: 'harbour', name: 'Harbour Mix' },
    ];
    const groups = groupCuratedLists(defs);

    it('treats a suffix as a stem only when two lists share it', () => {
        const anime = groups.filter((g) => g.lists.some((l) => l.id.startsWith('north-anime')));
        expect(anime.map((g) => g.id)).toEqual(['north-anime', 'north-anime-movies']);
        expect(anime[1].lists).toEqual([
            { id: 'north-anime-movies', name: '🎌 North Anime Movies', kind: 'single' },
        ]);
    });

    it('never gives two groups the same id, even when a stem equals an ungrouped list id', () => {
        const ids = groups.map((g) => g.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(groups.find((g) => g.lists.length === 2)?.lists.map((l) => l.id)).toEqual([
            'harbour-movies',
            'harbour-shows',
        ]);
    });

    it('resolves the lone suffixed list to its own group', () => {
        expect(findCuratedGroup(groups, 'North Anime Movies')?.id).toBe('north-anime-movies');
        expect(findCuratedGroup(groups, 'north-anime-movies')?.lists).toHaveLength(1);
    });
});

describe('groupSourceListIds', () => {
    const groups = groupCuratedLists(DEFS);
    it('reads every list of a stem, an -all list too (its id says nothing about its content)', () => {
        expect(groupSourceListIds(groups[1])).toEqual([
            'lantern-movies',
            'lantern-shows',
            'lantern-all',
        ]);
    });
    it('uses every list of the group', () => {
        expect(groupSourceListIds(groups[0])).toEqual(['harbour-movies', 'harbour-shows']);
    });
});

describe('findCuratedGroup', () => {
    const groups = groupCuratedLists(DEFS);
    it('finds a group by id, by label, by list id and by list name, ignoring case and emoji', () => {
        expect(findCuratedGroup(groups, 'harbour')?.id).toBe('harbour');
        expect(findCuratedGroup(groups, 'HARBOUR plus')?.id).toBe('harbour');
        expect(findCuratedGroup(groups, 'harbour-shows')?.id).toBe('harbour');
        expect(findCuratedGroup(groups, '🔴 Harbour Plus Movies')?.id).toBe('harbour');
        expect(findCuratedGroup(groups, 'pixel features')?.id).toBe('pixel-movies');
    });
    it('returns null for nothing and for an unknown name', () => {
        expect(findCuratedGroup(groups, '   ')).toBeNull();
        expect(findCuratedGroup(groups, 'unknown service')).toBeNull();
    });
});

describe('helpers', () => {
    it('strips emoji, flags and the trailing type word only', () => {
        expect(stripEmoji('🎌 Pixel  Features')).toBe('Pixel Features');
        expect(stripEmoji('🇩🇪 Local Picks')).toBe('Local Picks');
        expect(stripTypeWord('🔴 Harbour Plus Movies')).toBe('Harbour Plus');
        expect(stripTypeWord('Shows Of The Week')).toBe('Shows Of The Week');
    });

    it('interleaves two lists, starting with the first, the longer one trailing', () => {
        expect(interleave(['m1', 'm2', 'm3'], ['s1'])).toEqual(['m1', 's1', 'm2', 'm3']);
        expect(interleave([], ['s1', 's2'])).toEqual(['s1', 's2']);
    });
});

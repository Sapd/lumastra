// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shared surface (plugin `ctx.ai` bridge: the shoutbox bot answers in a
 * room everyone reads) must expose no tool that reads or changes the asker's
 * personal state. This test enumerates EVERY tool name: a new tool fails it
 * until someone decides which side of the line it is on.
 */
import { describe, it, expect } from 'vitest';
import { buildAssistantTools } from './registry.js';
import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';

const N = ASSISTANT_TOOL_NAMES;

/** Tools that read only the access-scoped catalogue. */
const SHARED_SAFE: string[] = [
    N.SEARCH_MEDIA,
    N.SEARCH_MUSIC,
    N.SEARCH_BOOKS,
    N.GET_DETAILS,
    N.SIMILAR_TO,
    N.TV_GUIDE,
    N.CHECK_AVAILABILITY,
];

/** Everything else: personal reads, cross-user reads, operational reads, UI, writes. */
const NOT_SHARED: string[] = [
    N.SERIES_PROGRESS,
    N.BUILD_WATCH_PLAN,
    N.GET_RECOMMENDATIONS,
    N.GET_HISTORY,
    N.GET_LISTS,
    N.LIST_PEOPLE_AND_DEVICES,
    N.GET_ACTIVE_STREAMS,
    N.SHOW_CARDS,
    N.SUGGEST_FOLLOWUPS,
    N.NAVIGATE,
    N.PLAY,
    N.EDIT_WATCHLIST,
    N.SET_RATING,
    N.MARK_WATCHED,
    N.CREATE_REQUEST,
];

const ALL_GATES_OPEN = {
    liveTvAllowed: true,
    audiobooksEnabled: true,
    booksEnabled: true,
    streamsViewable: true,
    calendarViewable: true,
    socialWatchHistoryViewable: true,
    personalStatsEnabled: true,
    textToSoundEnabled: true,
    writeActionsEnabled: true,
    requestWritesEnabled: true,
    devicesEnabled: true,
    cardBuilder: () => [],
};

describe('shared surface tool set', () => {
    it('classifies every known tool name exactly once', () => {
        const all = Object.values(N).sort();
        expect([...SHARED_SAFE, ...NOT_SHARED].sort()).toEqual(all);
    });

    it('offers exactly the catalogue tools, with every gate open', () => {
        const names = buildAssistantTools({ ...ALL_GATES_OPEN, sharedSurface: true })
            .map((t) => t.name)
            .sort();
        expect(names).toEqual([...SHARED_SAFE].sort());
    });

    it('offers every tool on the private surface when the gates are open (control)', () => {
        const names = buildAssistantTools(ALL_GATES_OPEN)
            .map((t) => t.name)
            .sort();
        expect(names).toEqual(Object.values(N).sort());
    });

    it('switches off the personal branches of the merged catalogue tools', () => {
        const shared = buildAssistantTools({ ...ALL_GATES_OPEN, sharedSurface: true });
        const byName = new Map(shared.map((t) => [t.name, t]));
        // The model is not even told about them …
        expect(byName.get(N.SEARCH_MUSIC)!.description).not.toMatch(/plays most|personal/i);
        expect(byName.get(N.GET_DETAILS)!.description).not.toContain('includeEpisodes');
    });

    it('refuses a personal branch that is called anyway on a shared surface', async () => {
        const shared = buildAssistantTools({ ...ALL_GATES_OPEN, sharedSurface: true });
        const music = shared.find((t) => t.name === N.SEARCH_MUSIC)!;
        const sql = (() => {
            throw new Error('a personal branch must not reach the database');
        }) as never;
        for (const mode of ['top', 'picks']) {
            const result = await music.execute({ mode }, { sql } as never);
            expect(JSON.parse(result.summaryForModel)).toMatchObject({
                ok: false,
                reason: 'not_available',
            });
        }
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The assistant's guide search: German and English titles, any word, only
 * programmes that have not ended, only channels the lineup shows, and how far
 * the guide reaches.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../../tests/integration/setup/test-database.js';
import { bulkCreateChannels } from './livetv-channels.queries.js';
import {
    getEarliestGuideStarts,
    getGuideHorizon,
    guideSearchTerms,
    searchGuideProgrammes,
} from './livetv-programs.queries.js';

const HOUR = 3600_000;

describe('guide search for the assistant', () => {
    let sql: postgres.Sql;
    let sourceId: string;
    /** One clock per test, so the same broadcast gets the same start on two channels. */
    let t0 = Date.now();

    beforeAll(() => {
        sql = getTestDb();
    });
    afterAll(async () => {
        await closeTestDb();
    });
    beforeEach(async () => {
        t0 = Date.now();
        await sql.unsafe(
            'TRUNCATE TABLE livetv_programs, livetv_channels, livetv_categories, livetv_backup_groups, livetv_sources, media_items RESTART IDENTITY CASCADE',
        );
        sourceId = crypto.randomUUID();
        await sql`
            INSERT INTO livetv_sources (id, name, source_type, max_streams)
            VALUES (${sourceId}::uuid, 'Test Source', 'm3u', 2)
        `;
    });

    async function channel(name: string, visible = true): Promise<string> {
        const id = crypto.randomUUID();
        await bulkCreateChannels(sql, {
            channels: [
                { id, name, streamUrl: `http://${name.replace(/\W/g, '')}.test/live`, sourceId },
            ],
            categories: [],
            backupGroups: [],
        });
        if (!visible) await sql`UPDATE livetv_channels SET is_visible = false WHERE id = ${id}`;
        return id;
    }

    async function program(
        channelId: string,
        title: string,
        startOffsetMs: number,
        lengthMs = 2 * HOUR,
        description: string | null = null,
    ): Promise<void> {
        const start = new Date(t0 + startOffsetMs);
        const end = new Date(start.getTime() + lengthMs);
        await sql`
            INSERT INTO livetv_programs (channel_id, title, description, start_time, end_time)
            VALUES (${channelId}::uuid, ${title}, ${description}, ${start}, ${end})
        `;
    }

    const search = (query: string, mode: 'all' | 'any' = 'all') =>
        searchGuideProgrammes(sql, { terms: guideSearchTerms(query), mode, limit: 20 });

    it('finds a German title that the English full-text search misses', async () => {
        const ch = await channel('Sport Eins');
        await program(ch, 'Fußball: Bundesliga – Bayern – Dortmund', 3 * HOUR);
        const rows = await search('Bundesliga Spiel', 'any');
        expect(rows.map((r) => r.title)).toEqual(['Fußball: Bundesliga – Bayern – Dortmund']);
        expect(rows[0].channels.map((c) => c.name)).toEqual(['Sport Eins']);
    });

    it('folds umlauts and eszett on both sides', async () => {
        const ch = await channel('Sport Eins');
        await program(ch, 'Fußball Länderspiel', HOUR);
        await program(ch, 'Köln gegen Mainz', 2 * HOUR);
        expect((await search('Fussball')).length).toBe(1);
        expect((await search('Laenderspiel')).length).toBe(1);
        expect((await search('Köln')).length).toBe(1);
        expect((await search('koeln')).length).toBe(1);
    });

    it('requires every word in all mode and any word in any mode', async () => {
        const ch = await channel('Sport Eins');
        await program(ch, 'Bundesliga Konferenz', HOUR);
        await program(ch, 'Tennis Konferenz', 2 * HOUR);
        expect((await search('Bundesliga Tennis')).length).toBe(0);
        const any = await search('Bundesliga Konferenz', 'any');
        // The programme that matches both words ranks first.
        expect(any.map((r) => r.title)).toEqual(['Bundesliga Konferenz', 'Tennis Konferenz']);
    });

    it('matches word starts in titles, not the middle of a word', async () => {
        const ch = await channel('Sport Eins');
        await program(ch, 'Bundesliga-Spiel des Tages', HOUR);
        await program(ch, 'Topspiel am Samstag', 2 * HOUR);
        expect((await search('spiel')).map((r) => r.title)).toEqual(['Bundesliga-Spiel des Tages']);
    });

    it('ranks a title hit before a description hit, live before later', async () => {
        const ch = await channel('Sport Eins');
        await program(ch, 'Nachrichten', HOUR, HOUR, 'Mit Bundesliga-Ergebnissen');
        await program(ch, 'Bundesliga morgen', 20 * HOUR);
        await program(ch, 'Bundesliga live', -HOUR, 3 * HOUR);
        const rows = await search('Bundesliga');
        expect(rows.map((r) => r.title)).toEqual([
            'Bundesliga live',
            'Bundesliga morgen',
            'Nachrichten',
        ]);
        expect(rows[0].is_live).toBe(true);
        expect(rows[1].is_live).toBe(false);
    });

    it('leaves out programmes that have ended', async () => {
        const ch = await channel('Sport Eins');
        await program(ch, 'Bundesliga gestern', -5 * HOUR, 2 * HOUR);
        await program(ch, 'Bundesliga gerade vorbei', -2 * HOUR, 1.9 * HOUR);
        await program(ch, 'Bundesliga läuft', -HOUR, 2 * HOUR);
        expect((await search('Bundesliga')).map((r) => r.title)).toEqual(['Bundesliga läuft']);
    });

    it('leaves out hidden channels and lists one row for a broadcast on two channels', async () => {
        const a = await channel('Kanal A');
        const b = await channel('Kanal B');
        const hidden = await channel('Kanal Versteckt', false);
        await program(a, 'Bundesliga Topspiel', HOUR);
        await program(b, 'Bundesliga Topspiel', HOUR);
        await program(hidden, 'Bundesliga Topspiel', HOUR);
        const rows = await search('Bundesliga');
        expect(rows).toHaveLength(1);
        expect(rows[0].channels.map((c) => c.name).sort()).toEqual(['Kanal A', 'Kanal B']);
    });

    it('reports the latest programme start of the visible channels as the horizon', async () => {
        expect(await getGuideHorizon(sql)).toBeNull();
        const a = await channel('Kanal A');
        const hidden = await channel('Kanal Versteckt', false);
        await program(a, 'Frueh', 5 * HOUR);
        await program(a, 'Spaet', 30 * HOUR);
        await program(hidden, 'Sehr spaet', 100 * HOUR);
        const horizon = await getGuideHorizon(sql);
        expect(horizon).not.toBeNull();
        expect(Math.abs(horizon!.getTime() - (Date.now() + 30 * HOUR))).toBeLessThan(60_000);
    });

    it('turns a query into safe words', () => {
        expect(guideSearchTerms('wann ist das Bundesliga-Spiel & "Bayern":*')).toEqual([
            'bundesliga',
            'spiel',
            'bayern',
        ]);
        expect(guideSearchTerms(':* & |')).toEqual([]);
    });

    it('finds the earliest start of each exact title, past airings included', async () => {
        const ch = await channel('Sport Eins');
        await program(ch, 'Alpha FC - Beta SC', 20 * HOUR);
        await program(ch, 'Alpha FC - Beta SC', -30 * HOUR, HOUR);
        await program(ch, 'Alpha FC - Beta SC', 44 * HOUR);
        await program(ch, 'Quiz Show', 2 * HOUR);
        const rows = await getEarliestGuideStarts(sql, ['Alpha FC - Beta SC', 'Nothing Here']);
        expect(rows).toHaveLength(1);
        expect(rows[0].title).toBe('Alpha FC - Beta SC');
        expect(rows[0].first_start.getTime()).toBe(t0 - 30 * HOUR);
        expect(await getEarliestGuideStarts(sql, [])).toEqual([]);
    });

    it('ignores airings older than 7 days (last season) and hidden channels in the earliest lookup', async () => {
        const ch = await channel('Sport Eins');
        const hidden = await channel('Kanal Versteckt', false);
        await program(ch, 'Alpha FC - Beta SC', -400 * 24 * HOUR, HOUR);
        await program(ch, 'Alpha FC - Beta SC', -8 * 24 * HOUR, HOUR);
        await program(hidden, 'Alpha FC - Beta SC', -2 * 24 * HOUR, HOUR);
        await program(ch, 'Alpha FC - Beta SC', 5 * 24 * HOUR);
        await program(ch, 'Gamma - Delta', -3 * 24 * HOUR, HOUR);
        const rows = await getEarliestGuideStarts(sql, ['Alpha FC - Beta SC', 'Gamma - Delta']);
        const byTitle = new Map(rows.map((r) => [r.title, r.first_start.getTime()]));
        expect(byTitle.get('Alpha FC - Beta SC')).toBe(t0 + 5 * 24 * HOUR);
        expect(byTitle.get('Gamma - Delta')).toBe(t0 - 3 * 24 * HOUR);
    });

    it('returns the genres of a programme', async () => {
        const ch = await channel('Sport Eins');
        await program(ch, 'Alpha - Beta', 2 * HOUR);
        await sql`UPDATE livetv_programs SET genres = ARRAY['Sport', 'Fußball']`;
        const rows = await search('Alpha');
        expect(rows[0].genres).toBe('Sport Fußball');
    });

    it('stays cheap on a guide of 81,000 programmes (the size of prod)', async () => {
        const ch = await channel('Sport Eins');
        await sql`
            INSERT INTO livetv_programs (channel_id, title, description, start_time, end_time)
            SELECT ${ch}::uuid, 'Show ' || g || ' - Team ' || (g % 500), 'Folge ' || g,
                   ${new Date(t0)}::timestamptz + (g || ' minutes')::interval,
                   ${new Date(t0)}::timestamptz + ((g + 45) || ' minutes')::interval
            FROM generate_series(1, 81000) AS g
        `;
        await sql`ANALYZE livetv_programs`;
        const titles = Array.from(
            { length: 12 },
            (_, i) => `Show ${i + 100} - Team ${(i + 100) % 500}`,
        );

        const timed = async <T>(run: () => Promise<T>): Promise<[T, number]> => {
            const begin = performance.now();
            const out = await run();
            return [out, performance.now() - begin];
        };
        // Warm the plans once, then measure.
        await getEarliestGuideStarts(sql, titles);
        await search('Show Team', 'any');
        const [lookup, lookupMs] = await timed(() => getEarliestGuideStarts(sql, titles));
        const [, searchMs] = await timed(() => search('Show 100 Team', 'all'));
        console.log(
            `[guide-repeat-cost] 81k programmes: repeat lookup of 12 titles ${lookupMs.toFixed(1)} ms, existing guide search ${searchMs.toFixed(1)} ms`,
        );
        expect(lookup).toHaveLength(12);
        // Generous: a regression to something that scans per title would be seconds.
        expect(lookupMs).toBeLessThan(500);
    });
});

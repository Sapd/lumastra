// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Live TV picks against real PostgreSQL: the programme capture (snapshot +
 * watched span), the guide candidates (lineup channels, sports words, show
 * titles, slot channels, null genres), the stored picks (replace, read window,
 * hidden channel fallback, dismissal) and the whole hourly computation.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type postgres from 'postgres';
import { getTestDb, closeTestDb } from '../../../../../tests/integration/setup/test-database.js';
import { bulkCreateChannels } from './livetv-channels.queries.js';
import {
    dismissPick,
    getCurrentProgrammeForFeed,
    listCurrentPicks,
    listGuideCandidates,
    listLineupTunes,
    listProgrammeViews,
    replaceUserPicks,
    upsertProgrammeView,
    type PickWriteRow,
} from './livetv-picks.queries.js';
import { computeAllLiveTvPicks } from '../../services/livetv/livetv-picks/livetv-picks.service.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

describe('livetv picks queries', () => {
    let sql: postgres.Sql;
    let sourceId: string;
    let userId: string;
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
            'TRUNCATE TABLE livetv_programme_views, user_livetv_picks, user_livetv_pick_dismissals, livetv_channel_watch_history, livetv_programs, livetv_channels, livetv_categories, livetv_backup_groups, livetv_sources, media_items RESTART IDENTITY CASCADE',
        );
        sourceId = crypto.randomUUID();
        await sql`
            INSERT INTO livetv_sources (id, name, source_type, max_streams)
            VALUES (${sourceId}::uuid, 'Picks Source', 'm3u', 2)
        `;
        const [u] = await sql<{ id: string }[]>`
            INSERT INTO users (username) VALUES (${`picks-${crypto.randomUUID()}`}) RETURNING id
        `;
        userId = u.id;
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
        genres: string[] | null = null,
    ): Promise<void> {
        const start = new Date(t0 + startOffsetMs);
        await sql`
            INSERT INTO livetv_programs (channel_id, title, description, start_time, end_time, genres)
            VALUES (${channelId}::uuid, ${title}, ${'Invented description'}, ${start},
                    ${new Date(start.getTime() + lengthMs)}, ${genres})
        `;
    }

    it('captures the programme on now and adds each beat, capped, to its watched time', async () => {
        const ch = await channel('Sport Nord');
        await program(ch, 'Live BL: Nordhafen - Altbach', -30 * MIN);
        const now = await getCurrentProgrammeForFeed(sql, ch);
        expect(now?.title).toBe('Live BL: Nordhafen - Altbach');

        await upsertProgrammeView(sql, userId, ch, 'live bl nordhafen altbach', now!);
        // Two minutes later: two minutes added.
        await sql`UPDATE livetv_programme_views SET last_seen_at = now() - interval '2 minutes'`;
        await upsertProgrammeView(sql, userId, ch, 'live bl nordhafen altbach', now!);
        let [row] = await sql<{ watched_seconds: number }[]>`
            SELECT watched_seconds FROM livetv_programme_views`;
        expect(row.watched_seconds).toBeGreaterThanOrEqual(119);
        expect(row.watched_seconds).toBeLessThanOrEqual(125);
        // Back after an hour away: at most one capped beat, not the hour.
        await sql`UPDATE livetv_programme_views SET last_seen_at = now() - interval '1 hour'`;
        await upsertProgrammeView(sql, userId, ch, 'live bl nordhafen altbach', now!);
        [row] = await sql<{ watched_seconds: number }[]>`
            SELECT watched_seconds FROM livetv_programme_views`;
        expect(row.watched_seconds).toBeLessThanOrEqual(125 + 180);
        // Under ten minutes: not listed as a real view yet.
        expect(await listProgrammeViews(sql, userId, 90)).toEqual([]);
        await sql`UPDATE livetv_programme_views SET watched_seconds = 900`;
        expect(await listProgrammeViews(sql, userId, 90)).toHaveLength(1);
    });

    it('lists guide candidates: sports words, followed titles, slot channels; lineup channels only', async () => {
        const sport = await channel('Sport Nord');
        const hidden = await channel('Sport Versteckt', false);
        const general = await channel('Allgemein Eins');
        await program(sport, 'Live BL: Nordhafen - Altbach', HOUR);
        await program(hidden, 'Live BL: Moorbach - Kranstadt', HOUR);
        await program(general, 'Abendjournal', 2 * HOUR, 30 * MIN);
        await program(general, 'Kochen mit Freunden', 3 * HOUR, HOUR, ['Kochen']);
        await program(general, 'Handball heute', 4 * HOUR, HOUR, ['Sport']);
        await program(general, 'Krimiabend', 30 * HOUR);

        const rows = await listGuideCandidates(sql, {
            lookbackHours: 48,
            horizonHours: 36,
            showTitles: ['ABENDJOURNAL'],
            slotChannelIds: [],
        });
        // Not the hidden channel's match, not the unrelated "Krimiabend".
        expect(rows.map((r) => r.title).sort()).toEqual([
            'Abendjournal',
            'Handball heute',
            'Live BL: Nordhafen - Altbach',
        ]);
        expect(rows.find((r) => r.title === 'Handball heute')?.genres_text).toBe('Sport');

        const withSlot = await listGuideCandidates(sql, {
            lookbackHours: 48,
            horizonHours: 36,
            showTitles: [],
            slotChannelIds: [general],
        });
        expect(withSlot.map((r) => r.title)).toContain('Kochen mit Freunden');
    });

    it('maps tunes to lineup channels and drops channels the lineup no longer shows', async () => {
        const shown = await channel('Sport Nord');
        const gone = await channel('Sport Weg', false);
        await sql`
            INSERT INTO livetv_channel_watch_history (user_id, channel_id)
            VALUES (${userId}::uuid, ${shown}::uuid), (${userId}::uuid, ${gone}::uuid)
        `;
        const tunes = await listLineupTunes(sql, userId, 90);
        expect(tunes.map((t) => t.channel_id)).toEqual([shown]);
    });

    function pick(
        channelIds: string[],
        startOffsetMs: number,
        titleKey = 'live bl nordhafen talheim',
    ): PickWriteRow {
        return {
            titleKey,
            title: 'Live BL: Nordhafen - Talheim',
            description: null,
            start: new Date(t0 + startOffsetMs),
            end: new Date(t0 + startOffsetMs + 2 * HOUR),
            channelIds,
            reason: 'club',
            reasonLabel: 'Nordhafen',
            competition: 'Bundesliga',
            home: 'Nordhafen',
            away: 'Talheim',
            score: 402,
        };
    }

    it('reads picks in the window, falls back past a hidden channel, and honours dismissals', async () => {
        const hidden = await channel('Sport Versteckt', false);
        const shown = await channel('Sport Nord');
        await replaceUserPicks(sql, userId, [
            pick([hidden, shown], 30 * MIN),
            pick([shown], 5 * HOUR, 'later'),
            pick([hidden], 10 * MIN, 'only hidden'),
        ]);
        let rows = await listCurrentPicks(sql, userId, 135);
        expect(rows.map((r) => [r.title_key, r.channel_name])).toEqual([
            ['live bl nordhafen talheim', 'Sport Nord'],
        ]);

        await dismissPick(sql, userId, 'live bl nordhafen talheim', rows[0].start_time);
        rows = await listCurrentPicks(sql, userId, 135);
        expect(rows).toEqual([]);

        // A replace drops the old set entirely.
        await replaceUserPicks(sql, userId, []);
        expect(await sql`SELECT 1 FROM user_livetv_picks`).toHaveLength(0);
    });

    it('computes picks end to end from captured views', async () => {
        const sport = await channel('Sport Nord');
        // Two past matches of one invented club, watched for an hour each.
        for (const [title, daysAgo] of [
            ['Live BL: Nordhafen - Altbach', 14],
            ['Live BL: Moorbach - Nordhafen', 7],
        ] as const) {
            const start = new Date(t0 - daysAgo * 24 * HOUR);
            await sql`
                INSERT INTO livetv_programme_views
                    (user_id, title_key, programme_start, programme_end, channel_id, title,
                     watched_seconds)
                VALUES (${userId}::uuid, ${title.toLowerCase()}, ${start},
                        ${new Date(start.getTime() + 2 * HOUR)}, ${sport}::uuid, ${title}, 3600)
            `;
        }
        await program(sport, 'Live BL: Nordhafen - Talheim', 40 * MIN);
        await program(sport, 'Live BL: Kranstadt - Lindau', 3 * HOUR);

        // A pick left over for a user without viewing is pruned.
        const [other] = await sql<{ id: string }[]>`
            INSERT INTO users (username) VALUES (${`picks-other-${crypto.randomUUID()}`}) RETURNING id
        `;
        await replaceUserPicks(sql, other.id, [pick([sport], 30 * MIN, 'stale')]);

        const stats = await computeAllLiveTvPicks(sql);
        expect(stats.usersWithPicks).toBe(1);
        expect(stats.failedUsers).toBe(0);
        expect(
            await sql`SELECT 1 FROM user_livetv_picks WHERE user_id = ${other.id}::uuid`,
        ).toHaveLength(0);
        const rows = await listCurrentPicks(sql, userId, 135);
        expect(rows.map((r) => [r.reason, r.home, r.away])).toEqual([
            ['club', 'Nordhafen', 'Talheim'],
        ]);
    });
});

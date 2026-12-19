// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Live TV picks: the programmes a viewer had on (livetv_programme_views), the
 * precomputed "on now / soon for you" rows (user_livetv_picks) and the
 * dismissals of those rows (user_livetv_pick_dismissals). Migration 16.480.0.
 *
 * The guide (livetv_programs) is replaced on every EPG import and keeps about
 * a day of the past, so what a viewer watched is snapshotted at watch time:
 * title, description and genres, not a programme id.
 *
 * @module server/database/queries/livetv-picks.queries
 */

import type postgres from 'postgres';
import { lineupChannelOf } from './livetv-channels.queries.js';

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

export interface CurrentProgrammeRow {
    title: string;
    description: string | null;
    genres: string[] | null;
    start_time: Date;
    end_time: Date;
}

/**
 * What a feed is showing now: its own guide entry, else the entry of another
 * feed of the same station (the HD and SD feeds of a station often carry the
 * guide on only one of them).
 */
export async function getCurrentProgrammeForFeed(
    sql: postgres.Sql,
    channelId: string,
): Promise<CurrentProgrammeRow | null> {
    const rows = await sql<CurrentProgrammeRow[]>`
        SELECT lp.title, lp.description, lp.genres, lp.start_time, lp.end_time
        FROM livetv_channels me
        JOIN livetv_channels sib
          ON sib.id = me.id
          OR (me.backup_group_id IS NOT NULL AND sib.backup_group_id = me.backup_group_id)
        JOIN livetv_programs lp ON lp.channel_id = sib.id
        WHERE me.id = ${channelId}::uuid
          AND lp.start_time <= now() AND lp.end_time > now()
        ORDER BY (sib.id = me.id) DESC, lp.start_time DESC
        LIMIT 1
    `;
    return rows[0] ?? null;
}

/** Longest stretch one heartbeat may add: a longer gap means they left and came back. */
export const MAX_BEAT_SECONDS = 180;

/**
 * The viewer has this programme on now. The first call stores it; each later
 * call adds the time since the previous one (at most MAX_BEAT_SECONDS) to
 * `watched_seconds`. Two replicas beating for one session add the gap once:
 * the second sees the `last_seen_at` the first just wrote.
 */
export async function upsertProgrammeView(
    sql: postgres.Sql,
    userId: string,
    channelId: string,
    titleKey: string,
    programme: CurrentProgrammeRow,
): Promise<void> {
    await sql`
        INSERT INTO livetv_programme_views
            (user_id, title_key, programme_start, programme_end, channel_id, title, description, genres)
        VALUES (
            ${userId}::uuid, ${titleKey}, ${programme.start_time}, ${programme.end_time},
            ${channelId}::uuid, ${programme.title.slice(0, 300)},
            ${programme.description ? programme.description.slice(0, 600) : null},
            ${programme.genres}
        )
        ON CONFLICT (user_id, title_key, programme_start) DO UPDATE
           SET watched_seconds = livetv_programme_views.watched_seconds + LEAST(
                   GREATEST(EXTRACT(EPOCH FROM now() - livetv_programme_views.last_seen_at), 0),
                   ${MAX_BEAT_SECONDS}
               )::int,
               last_seen_at = GREATEST(livetv_programme_views.last_seen_at, now())
    `;
}

// ---------------------------------------------------------------------------
// Inputs of the picks task
// ---------------------------------------------------------------------------

/** Users with Live TV viewing in the window: the only ones a pick can exist for. */
export async function listUsersWithLiveTvViewing(
    sql: postgres.Sql,
    windowDays: number,
): Promise<string[]> {
    const rows = await sql<{ user_id: string }[]>`
        SELECT user_id::text FROM livetv_channel_watch_history
         WHERE watched_at > now() - make_interval(days => ${windowDays})
        UNION
        SELECT user_id::text FROM livetv_programme_views
         WHERE last_seen_at > now() - make_interval(days => ${windowDays})
    `;
    return rows.map((r) => r.user_id);
}

export interface ProgrammeViewRow {
    title: string;
    description: string | null;
    genres: string[] | null;
    programme_start: Date;
    programme_end: Date;
    watched_seconds: number;
}

/**
 * The views long enough to mean something (10 minutes, or half of a shorter
 * programme), newest first: brief zapping rows never crowd out real ones.
 */
export async function listProgrammeViews(
    sql: postgres.Sql,
    userId: string,
    windowDays: number,
): Promise<ProgrammeViewRow[]> {
    return sql<ProgrammeViewRow[]>`
        SELECT title, description, genres, programme_start, programme_end, watched_seconds
        FROM livetv_programme_views
        WHERE user_id = ${userId}::uuid
          AND last_seen_at > now() - make_interval(days => ${windowDays})
          AND watched_seconds >= LEAST(
              600, EXTRACT(EPOCH FROM programme_end - programme_start) / 2
          )
        ORDER BY programme_start DESC
        LIMIT 2000
    `;
}

export interface LineupTuneRow {
    channel_id: string;
    watched_at: Date;
}

/**
 * The viewer's channel tunes, each mapped to the channel the lineup shows for
 * it (another feed of the same station counts as the same channel). Tunes of
 * channels the lineup no longer shows are left out.
 */
export async function listLineupTunes(
    sql: postgres.Sql,
    userId: string,
    windowDays: number,
): Promise<LineupTuneRow[]> {
    return sql<LineupTuneRow[]>`
        SELECT shown.id::text AS channel_id, h.watched_at
        FROM livetv_channel_watch_history h
        JOIN livetv_channels lc ON lc.id = h.channel_id
        CROSS JOIN LATERAL (SELECT ${lineupChannelOf(sql)} AS id) shown
        WHERE h.user_id = ${userId}::uuid
          AND h.watched_at > now() - make_interval(days => ${windowDays})
          AND shown.id IS NOT NULL
        ORDER BY h.watched_at DESC
        LIMIT 5000
    `;
}

export interface GuideCandidateRow {
    title: string;
    description: string | null;
    /** Genres joined with `|` (array_agg cannot collect arrays of different lengths). */
    genres_text: string | null;
    start_time: Date;
    end_time: Date;
    /** Lineup channels airing it, in lineup order. */
    channel_ids: string[];
}

/** Most broadcasts one candidate query returns; the caller logs when it is reached. */
export const GUIDE_CANDIDATE_LIMIT = 50_000;

/** Title words that make a programme a sports candidate (refined in JS). */
const SPORT_TITLE_PATTERN =
    '(fu(ß|ss)ball|football|soccer|bundesliga|(^|[^[:alnum:]])BL:|liga|league|pokal|(^|[^[:alnum:]])cup([^[:alnum:]]|$)|spieltag|match|sport|(^|[^[:alnum:]])(nfl|nba|nhl)([^[:alnum:]]|$)|formel|formula|handball|basketball|eishockey|hockey|tennis|darts|boxen|boxing)';

/**
 * Programmes from `lookbackHours` ago until `horizonHours` ahead that can match anyone's
 * interests: sports, the given show titles (case-insensitive, exact), and
 * everything on the given slot channels. One row per broadcast, with the
 * lineup channels that air it (the rule of searchGuideProgrammes).
 */
export async function listGuideCandidates(
    sql: postgres.Sql,
    options: {
        /** How far back airings are loaded: earlier airings tell a replay from the live match. */
        lookbackHours: number;
        horizonHours: number;
        showTitles: readonly string[];
        slotChannelIds: readonly string[];
    },
): Promise<GuideCandidateRow[]> {
    const titles = [...new Set(options.showTitles.map((t) => t.toLowerCase()))];
    return sql<GuideCandidateRow[]>`
        WITH slot_feeds AS MATERIALIZED (
            -- Every feed of the slot channels' stations: the guide may sit on any of them.
            SELECT f.id
            FROM livetv_channels s
            JOIN livetv_channels f
              ON f.id = s.id
              OR (s.backup_group_id IS NOT NULL AND f.backup_group_id = s.backup_group_id)
            WHERE s.id = ANY(${[...options.slotChannelIds]}::uuid[])
        ),
        window_rows AS MATERIALIZED (
            -- Filter the guide first; the lineup rule below then runs on the few rows left.
            SELECT lp.title, lp.description, lp.genres, lp.start_time, lp.end_time, lp.channel_id
            FROM livetv_programs lp
            WHERE lp.end_time > now() - make_interval(hours => ${options.lookbackHours})
              AND lp.start_time < now() + make_interval(hours => ${options.horizonHours})
              AND (
                  lp.title ~* ${SPORT_TITLE_PATTERN}
                  OR array_to_string(lp.genres, ' ') ~* ${SPORT_TITLE_PATTERN}
                  OR lower(lp.title) = ANY(${titles}::text[])
                  OR lp.channel_id IN (SELECT id FROM slot_feeds)
              )
        ),
        matched AS (
            SELECT w.title, w.description, w.genres, w.start_time, w.end_time,
                   shown.id AS channel_id, dc.sort_order
            FROM window_rows w
            JOIN livetv_channels lc ON lc.id = w.channel_id
            CROSS JOIN LATERAL (SELECT ${lineupChannelOf(sql)} AS id) shown
            JOIN livetv_channels dc ON dc.id = shown.id
            WHERE NOT EXISTS (
                SELECT 1 FROM livetv_sources ds
                WHERE ds.id = lc.source_id AND ds.deleting_since IS NOT NULL
            )
        )
        SELECT title,
               (array_remove(array_agg(description), NULL))[1] AS description,
               MAX(array_to_string(genres, '|')) AS genres_text,
               start_time, end_time,
               array_agg(channel_id::text ORDER BY sort_order, channel_id) AS channel_ids,
               MIN(sort_order) AS first_sort
        FROM matched
        GROUP BY title, start_time, end_time
        ORDER BY start_time, MIN(sort_order)
        LIMIT ${GUIDE_CANDIDATE_LIMIT}
    `;
}

// ---------------------------------------------------------------------------
// Stored picks
// ---------------------------------------------------------------------------

export interface PickWriteRow {
    titleKey: string;
    title: string;
    description: string | null;
    start: Date;
    end: Date;
    channelIds: readonly string[];
    reason: string;
    reasonLabel: string | null;
    competition: string | null;
    home: string | null;
    away: string | null;
    score: number;
}

/** Replace the user's picks with these (one transaction: readers never see a half-written set). */
export async function replaceUserPicks(
    sql: postgres.Sql,
    userId: string,
    picks: readonly PickWriteRow[],
): Promise<void> {
    await sql.begin(async (tx) => {
        await tx`DELETE FROM user_livetv_picks WHERE user_id = ${userId}::uuid`;
        if (picks.length === 0) return;
        const rows = picks.map((p) => ({
            user_id: userId,
            title_key: p.titleKey,
            start_time: p.start,
            end_time: p.end,
            title: p.title.slice(0, 300),
            description: p.description ? p.description.slice(0, 600) : null,
            channel_ids: `{${p.channelIds.join(',')}}`,
            reason: p.reason,
            reason_label: p.reasonLabel,
            competition: p.competition,
            home: p.home,
            away: p.away,
            score: p.score,
        }));
        await tx`
            INSERT INTO user_livetv_picks ${tx(
                rows,
                'user_id',
                'title_key',
                'start_time',
                'end_time',
                'title',
                'description',
                'channel_ids',
                'reason',
                'reason_label',
                'competition',
                'home',
                'away',
                'score',
            )}
            ON CONFLICT (user_id, title_key, start_time) DO NOTHING
        `;
    });
}

export interface PickReadRow {
    title_key: string;
    title: string;
    description: string | null;
    start_time: Date;
    end_time: Date;
    reason: string;
    reason_label: string | null;
    competition: string | null;
    home: string | null;
    away: string | null;
    score: number;
    channel_id: string;
    channel_name: string;
    logo_url: string | null;
}

/**
 * The user's picks that are on now or start within `aheadMinutes`, not
 * dismissed, each with the first of its channels the lineup still shows
 * (a channel hidden since the task ran drops out here).
 */
export async function listCurrentPicks(
    sql: postgres.Sql,
    userId: string,
    aheadMinutes: number,
): Promise<PickReadRow[]> {
    return sql<PickReadRow[]>`
        SELECT p.title_key, p.title, p.description, p.start_time, p.end_time, p.reason,
               p.reason_label, p.competition, p.home, p.away, p.score,
               ch.id::text AS channel_id, ch.name AS channel_name, ch.logo_url
        FROM user_livetv_picks p
        CROSS JOIN LATERAL (
            SELECT lc.id, COALESCE(lc.admin_display_name, mi.title) AS name,
                   mi.custom_poster_url AS logo_url
            FROM unnest(p.channel_ids) WITH ORDINALITY AS c(id, pos)
            JOIN livetv_channels lc ON lc.id = c.id
            JOIN media_items mi ON mi.id = lc.id
            WHERE ${lineupChannelOf(sql)} = lc.id
              AND NOT EXISTS (
                  SELECT 1 FROM livetv_sources ds
                  WHERE ds.id = lc.source_id AND ds.deleting_since IS NOT NULL
              )
            ORDER BY c.pos
            LIMIT 1
        ) ch
        WHERE p.user_id = ${userId}::uuid
          AND p.end_time > now() + interval '10 minutes'
          AND p.start_time < now() + make_interval(mins => ${aheadMinutes})
          AND NOT EXISTS (
              SELECT 1 FROM user_livetv_pick_dismissals d
              WHERE d.user_id = p.user_id AND d.title_key = p.title_key
                AND d.start_time = p.start_time
          )
        ORDER BY p.score DESC, p.start_time
        LIMIT 20
    `;
}

/** "Not interested" for this airing. Idempotent. */
export async function dismissPick(
    sql: postgres.Sql,
    userId: string,
    titleKey: string,
    start: Date,
): Promise<void> {
    await sql`
        INSERT INTO user_livetv_pick_dismissals (user_id, title_key, start_time)
        VALUES (${userId}::uuid, ${titleKey}, ${start})
        ON CONFLICT (user_id, title_key, start_time) DO NOTHING
    `;
}

/** Dismissals of airings long over (or stored long ago) are no longer needed. */
export async function pruneOldPickDismissals(sql: postgres.Sql): Promise<number> {
    const result = await sql`
        DELETE FROM user_livetv_pick_dismissals
        WHERE start_time < now() - interval '3 days' OR dismissed_at < now() - interval '7 days'
    `;
    return result.count;
}

/** Picks of users the task no longer computes for (no recent viewing), and picks long over. */
export async function pruneStalePicks(
    sql: postgres.Sql,
    activeUserIds: readonly string[],
): Promise<number> {
    const result = await sql`
        DELETE FROM user_livetv_picks
        WHERE NOT (user_id = ANY(${[...activeUserIds]}::uuid[])) OR end_time < now()
    `;
    return result.count;
}

/** Programme views older than the cutoff (the watch-history retention). */
export async function pruneProgrammeViews(sql: postgres.Sql, cutoff: Date): Promise<number> {
    const result = await sql`
        DELETE FROM livetv_programme_views WHERE last_seen_at < ${cutoff}
    `;
    return result.count;
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Live TV picks: the programmes a viewer probably wants that are on now or
 * start within two hours (GET /api/v1/me/livetv-picks), and "not interested"
 * for one airing (PUT /api/v1/me/livetv-picks/dismissal).
 */

import { z } from 'zod';

export const LiveTvPickReasonSchema = z
    .enum(['club', 'competition', 'show', 'slot'])
    .describe(
        'Why it was picked: a club the viewer follows plays, a followed league or cup, a programme they watch regularly, or the channel they usually have on at this time.',
    );

export const LiveTvPickSchema = z
    .object({
        titleKey: z
            .string()
            .describe(
                'Normalised programme title; with `start` it identifies the airing for a dismissal.',
            ),
        title: z.string().describe('Programme title from the TV guide.'),
        description: z.string().optional().describe('Guide description, shortened.'),
        start: z.string().datetime().describe('Start of the airing (ISO 8601).'),
        end: z.string().datetime().describe('End of the airing (ISO 8601).'),
        live: z.boolean().describe('On now.'),
        reason: LiveTvPickReasonSchema,
        reasonLabel: z
            .string()
            .optional()
            .describe('The club, competition or programme name the pick matched.'),
        competition: z.string().optional().describe('League or cup, for sport.'),
        home: z.string().optional().describe('First team named, for a match.'),
        away: z.string().optional().describe('Second team named, for a match.'),
        channel: z
            .object({
                id: z
                    .string()
                    .uuid()
                    .describe('Live TV channel id: play it with the Live TV start endpoint.'),
                name: z.string(),
                logoHref: z.string().optional().describe('Channel logo URL.'),
            })
            .describe('The channel to watch it on.'),
    })
    .describe('One Live TV programme picked for the viewer.');

export const LiveTvPicksResponseSchema = z
    .object({
        picks: z
            .array(LiveTvPickSchema)
            .describe('At most two, best first. Empty when nothing fits right now.'),
    })
    .describe('Live TV picks for the home page.');

export const LiveTvPickDismissalBodySchema = z
    .object({
        titleKey: z.string().min(1).max(300),
        start: z.string().datetime(),
    })
    .describe('The airing to stop suggesting.');

export type LiveTvPick = z.infer<typeof LiveTvPickSchema>;
export type LiveTvPicksResponse = z.infer<typeof LiveTvPicksResponseSchema>;
export type LiveTvPickDismissalBody = z.infer<typeof LiveTvPickDismissalBodySchema>;

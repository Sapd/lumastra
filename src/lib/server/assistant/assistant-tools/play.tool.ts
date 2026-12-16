// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `play`: start a movie, a series or ONE episode.
 *
 * An episode is addressed by the ref `search_media` returned for it. Its id is
 * looked up again through the access-scoped episode query, so an id the model
 * invented, remembered or read out of a hostile overview plays nothing.
 *
 * - Here, in the user's browser: nothing is written. The tool returns a
 *   client action with the watch URL. The client follows it by itself only
 *   when the call was made before any tool result entered the turn
 *   (`auto`); otherwise it shows a Play button.
 * - On another device: a pending action. The user's click sends `media.play`
 *   through the device-command service, which checks again that they may
 *   control that device and may see the title.
 *
 * @module server/assistant/assistant-tools/play.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import { playArgsSchema, type PlayArgs } from '../../../schemas/assistant-merged-tools.js';
import { searchEpisodesForAssistant } from '../../database/queries/episode-search.queries.js';
import { listAssistantDevices, matchDevices } from '../assistant-devices.js';
import { episodeCode, episodeRef } from './episode-row.js';
import { resolveTitleForWrite } from './resolve-title.js';
import { untrustedInline } from './untrusted-text.js';
import { proposeAction, toWriteTarget } from './write-flow.js';
import {
    mediaRef,
    mediaYear,
    refuseAmbiguous,
    refuseFailed,
    refuseNotFound,
    refuseWritesDisabled,
} from './write-result.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

const NOTHING_HAPPENED = 'Nothing was started.';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What `play` starts, whether it came from a title or from an episode ref. */
interface PlayTarget {
    mediaId: string;
    mediaType: 'movie' | 'tv' | 'episode';
    /** Name for the player link, the card and the confirmation. */
    title: string;
    /** Echoed to the model. */
    shared: Record<string, unknown>;
}

function refuse(reason: string, note: string, extra: Record<string, unknown> = {}) {
    return { summaryForModel: JSON.stringify({ ok: false, reason, ...extra, note }) };
}

/**
 * The episode behind a ref (`episode:<uuid>` or the bare uuid), or null when it
 * does not exist or this caller may not see it: the two are not told apart.
 */
async function resolveEpisode(
    ctx: AssistantToolContext,
    episodeId: string,
): Promise<PlayTarget | null> {
    const id = episodeId.trim().replace(/^episode:/i, '');
    if (!UUID_RE.test(id)) return null;
    const [ep] = await searchEpisodesForAssistant(
        ctx.sql,
        { episodeId: id, userId: null, limit: 1 },
        { deniedGroupIds: ctx.accessCtx.deniedGroupIds, ageRating: ctx.accessCtx.ageRating },
    );
    if (!ep) return null;
    const series = untrustedInline(ep.seriesTitle, 100);
    const title = `${series} ${episodeCode(Number(ep.seasonNumber), Number(ep.episodeNumber))}: ${untrustedInline(ep.title, 100)}`;
    return {
        mediaId: ep.id,
        mediaType: 'episode',
        title,
        shared: {
            title,
            series,
            season: Number(ep.seasonNumber),
            episode: Number(ep.episodeNumber),
            ref: episodeRef(ep.id),
        },
    };
}

export function buildPlayTool(caps: {
    /** Device remote control is enabled; without it only "play here" exists. */
    devices: boolean;
}): AssistantTool<PlayArgs> {
    return {
        name: ASSISTANT_TOOL_NAMES.PLAY,
        description: `Start a movie, series or ONE episode (episodeId), only when the user asked to play or watch it now. Without device it opens here.${
            caps.devices ? ' With device it is sent there after the user confirms on a card.' : ''
        }`,
        argsSchema: playArgsSchema,
        writeClass: 'confirmed',

        async execute(
            args: PlayArgs,
            ctx: AssistantToolContext,
        ): Promise<AssistantToolExecuteResult> {
            const result = await start(args, ctx);
            if (args.title === undefined || args.episodeId === undefined) return result;
            // Both given: the episode wins. Say so instead of dropping the title silently.
            try {
                const body = JSON.parse(result.summaryForModel) as Record<string, unknown>;
                return {
                    ...result,
                    summaryForModel: JSON.stringify({
                        ...body,
                        titleIgnored: true,
                        titleNote:
                            'Both a title and an episodeId were given: only the episode was used and the title was ignored.',
                    }),
                };
            } catch {
                return result;
            }
        },
    };

    async function start(
        args: PlayArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        {
            if (!ctx.writesAllowed) return refuseWritesDisabled(NOTHING_HAPPENED);

            let target: PlayTarget;
            if (args.episodeId !== undefined) {
                const found = await resolveEpisode(ctx, args.episodeId);
                if (!found) {
                    return refuse(
                        'not_found',
                        `No such episode is available here. ${NOTHING_HAPPENED} Search for it again with search_media and pass the ref of a result.`,
                    );
                }
                target = found;
            } else {
                const resolved = await resolveTitleForWrite(ctx, {
                    title: args.title!,
                    year: args.year,
                    mediaType: args.mediaType,
                });
                if (resolved.kind === 'not_found') {
                    return refuseNotFound({ ...args, title: args.title! }, NOTHING_HAPPENED);
                }
                if (resolved.kind === 'ambiguous') {
                    return refuseAmbiguous(resolved.candidates, NOTHING_HAPPENED);
                }
                const row = resolved.row;
                if (!row.is_available) {
                    return refuse(
                        'not_available',
                        `"${row.title}" is not in the library, so it cannot be played. ${NOTHING_HAPPENED}`,
                    );
                }
                const write = toWriteTarget(row);
                target = {
                    mediaId: write.mediaId,
                    mediaType: write.mediaType,
                    title: row.title,
                    shared: { title: row.title, year: mediaYear(row), ref: mediaRef(row) },
                };
            }
            const shared = target.shared;

            if (!args.device) {
                const auto = ctx.confirmRequired !== true;
                return {
                    summaryForModel: JSON.stringify({
                        ok: true,
                        action: auto ? 'opening_player' : 'play_button_shown',
                        ...shared,
                        note: auto
                            ? "The player is opening in the user's browser."
                            : 'A Play button is shown. It has NOT started: the user starts it with a click.',
                    }),
                    ui: [
                        {
                            type: 'client_action',
                            action: 'play',
                            href: `/watch/${encodeURIComponent(target.mediaId)}`,
                            title: target.title.slice(0, 200),
                            auto,
                        },
                    ],
                };
            }

            if (!caps.devices) {
                return refuse(
                    'not_available',
                    `Playing on another device is not available on this server. ${NOTHING_HAPPENED}`,
                );
            }
            let devices;
            try {
                devices = await listAssistantDevices(ctx.sql, ctx.user);
            } catch (err) {
                ctx.logger?.warn('play: device list failed', {
                    error: err instanceof Error ? err.name : String(err),
                });
                return refuseFailed(NOTHING_HAPPENED);
            }
            const matches = matchDevices(devices, args.device);
            if (matches.length === 0) {
                return refuse(
                    'device_not_found',
                    `No device of that name that this user may control. ${NOTHING_HAPPENED} Name the devices and ask which one.`,
                    {
                        devices: devices.map((d) => ({
                            name: d.name,
                            owner: d.owner,
                            online: d.online,
                        })),
                    },
                );
            }
            if (matches.length > 1) {
                return refuse(
                    'device_ambiguous',
                    `Several devices match. ${NOTHING_HAPPENED} Ask the user which one they mean.`,
                    {
                        devices: matches.map((d) => ({
                            name: d.name,
                            owner: d.owner,
                            online: d.online,
                        })),
                    },
                );
            }
            const [device] = matches;
            return proposeAction(ctx, {
                kind: 'play_on_device',
                payload: {
                    deviceSessionId: device.id,
                    item: {
                        mediaId: target.mediaId,
                        mediaType: target.mediaType,
                        title: target.title,
                    },
                },
                summary: `Play ${target.title} on ${device.name}`,
                display: { titles: [target.title], device: device.name },
                nothingHappened: NOTHING_HAPPENED,
                extra: { ...shared, device: device.name, deviceOnline: device.online },
            });
        }
    }
}

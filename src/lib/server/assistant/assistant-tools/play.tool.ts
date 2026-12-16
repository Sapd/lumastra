// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `play`: start a movie or series.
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
import { listAssistantDevices, matchDevices } from '../assistant-devices.js';
import { resolveTitleForWrite } from './resolve-title.js';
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

function refuse(reason: string, note: string, extra: Record<string, unknown> = {}) {
    return { summaryForModel: JSON.stringify({ ok: false, reason, ...extra, note }) };
}

export function buildPlayTool(caps: {
    /** Device remote control is enabled; without it only "play here" exists. */
    devices: boolean;
}): AssistantTool<PlayArgs> {
    return {
        name: ASSISTANT_TOOL_NAMES.PLAY,
        description: `Start a movie or series from the library, only when the user asked to play or watch it now. Without device it opens here.${
            caps.devices ? ' With device it is sent there after the user confirms on a card.' : ''
        }`,
        argsSchema: playArgsSchema,
        writeClass: 'confirmed',

        async execute(
            args: PlayArgs,
            ctx: AssistantToolContext,
        ): Promise<AssistantToolExecuteResult> {
            if (!ctx.writesAllowed) return refuseWritesDisabled(NOTHING_HAPPENED);

            const resolved = await resolveTitleForWrite(ctx, args);
            if (resolved.kind === 'not_found') return refuseNotFound(args, NOTHING_HAPPENED);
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
            const shared = { title: row.title, year: mediaYear(row), ref: mediaRef(row) };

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
                            href: `/watch/${encodeURIComponent(row.media_id)}`,
                            title: row.title.slice(0, 200),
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
                payload: { deviceSessionId: device.id, item: toWriteTarget(row) },
                summary: `Play ${row.title} on ${device.name}`,
                display: { titles: [row.title], device: device.name },
                nothingHappened: NOTHING_HAPPENED,
                extra: { ...shared, device: device.name, deviceOnline: device.online },
            });
        },
    };
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `list_people_and_devices`: resolve "the living-room TV" or "Anna's iPad" to
 * a device the user may control: their own, and devices whose owner granted
 * them control. People are the owners of those devices.
 *
 * @module server/assistant/assistant-tools/people-devices.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    listPeopleAndDevicesArgsSchema,
    type ListPeopleAndDevicesArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { listAssistantDevices } from '../assistant-devices.js';
import { completeResultCounts } from './result-counts.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export const listPeopleAndDevicesTool: AssistantTool<ListPeopleAndDevicesArgs> = {
    name: ASSISTANT_TOOL_NAMES.LIST_PEOPLE_AND_DEVICES,
    description:
        'Devices this user may send playback to, with owner and online state. Call before play with a device whose name you do not know.',
    argsSchema: listPeopleAndDevicesArgsSchema,

    async execute(
        _args: ListPeopleAndDevicesArgs,
        ctx: AssistantToolContext,
    ): Promise<AssistantToolExecuteResult> {
        const devices = await listAssistantDevices(ctx.sql, ctx.user);
        const people = [...new Set(devices.map((d) => d.owner))];
        return {
            summaryForModel: JSON.stringify({
                ...completeResultCounts(devices.length),
                devices: devices.map((d) => ({
                    id: d.id,
                    name: d.name,
                    type: d.type,
                    online: d.online,
                    owner: d.owner,
                    own: d.own,
                })),
                people,
                note:
                    devices.length === 0
                        ? 'This user has no device to send playback to.'
                        : 'Pass a device name or id to play. An offline device receives the command when it comes back within a few minutes.',
            }),
        };
    },
};

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/devices/[id]/commands/index.ts
 *   POST /devices/{id}/commands — send a command to one of your devices
 *   GET  /devices/{id}/commands — the device's own inbox (catch-up, scheduled)
 *
 * Design: docs/superpowers/specs/2026-10-16-device-remote-control-design.md.
 * Vocabulary: `$lib/schemas/device-commands.ts`.
 *
 * Auth: feature:DEVICE_AUTH → user, plus: POST needs ownership of `{id}` or a
 * household grant from its owner (foreign, ungranted or unknown devices answer
 * 404), GET needs `{id}` to be the calling
 * device itself.
 */

import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import {
    DeviceCommandRequestSchema,
    DeviceCommandSchema,
    type DeviceCommandRequest,
} from '$lib/schemas/device-commands.js';
import { listDeviceInbox } from '$lib/server/services/device-commands.service.js';
import { sendDeviceCommandForEvent } from '../../device-command-send.js';
import { deviceCommandProblem, isCallingDevice } from '../../device-access.js';

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

const InboxResponseSchema = z.object({
    items: z.array(DeviceCommandSchema),
});

const SentResponseSchema = z.object({
    command: DeviceCommandSchema,
    replayed: z.boolean().describe('true: an Idempotency-Key repeat, nothing new was sent'),
});

export const def = defineEndpoint({
    docs: {
        POST: {
            tags: ['Devices'],
            summary: 'Send a command to a device',
            stability: 'beta',
            auth: 'bearer',
            description:
                'Remote control of one of your own devices, or of a device whose owner granted you control (`/devices/grants`): start something (`media.play`, ' +
                '`livetv.tune`, `party.join`), control playback (`playback.*`, `queue.*`), or show ' +
                'a message (`ui.message`). Whether the command waits for the device (`queued`) or ' +
                'only applies now (`live`) is a property of its type. `expect` makes it apply only ' +
                'to what the device still plays (409 `stale_target` otherwise); `notBefore` ' +
                'schedules it. Optional `Idempotency-Key` header: a repeat within 24 h returns the ' +
                'first command. Problems carry `details`: `device_unsupported` (the device does not ' +
                'announce the type), `device_unreachable` (a live command and the device is not ' +
                'connected), `stale_target`, `simple_mode_locked`. Follow the command with ' +
                '`GET /devices/{id}/commands/{commandId}` or the `device.command_status` event. ' +
                'A Jellyfin client (`deviceSessionId` starts with `jf:`, `external: true` in ' +
                '`GET /devices`) has no acknowledgement: its command is final on this response ' +
                "(`status: applied` once handed to the client's open socket), is not stored, and " +
                '`GET`/`DELETE /devices/{id}/commands/{commandId}` answer 404 for it.',
            body: DeviceCommandRequestSchema,
            responses: {
                202: { schema: SentResponseSchema, description: 'Command accepted' },
                401: 'Authentication required',
                403: 'Not allowed (details simple_mode_locked) or Live TV permission missing',
                404: 'Device (or channel, party) not found',
                409: 'details device_unsupported, device_unreachable or stale_target',
                422: 'Validation failed',
                429: 'Too many commands',
                503: 'Cache service unavailable',
            },
        },
        GET: {
            tags: ['Devices'],
            summary: "A device's command inbox",
            stability: 'beta',
            auth: 'bearer',
            description:
                'For the device itself (`{id}` must be the calling device): every command it has ' +
                'not finished, oldest first, including scheduled ones (`notBefore` in the future). ' +
                'Read it on (re)connect to the event stream; live commands arrive as ' +
                '`device.command` events. Report what you did with ' +
                '`POST /devices/{id}/commands/{commandId}/result`.',
            responses: {
                200: { schema: InboxResponseSchema, description: 'Pending commands' },
                401: 'Authentication required',
                403: 'Not the calling device',
                503: 'Cache service unavailable',
            },
        },
    },
    auth: { kind: 'feature', flag: 'DEVICE_AUTH', then: { kind: 'user' } },
    request: {
        params: z.object({ id: z.string().min(1).max(128) }),
        body: DeviceCommandRequestSchema,
    },
    handlers: {
        GET: async (event) => {
            const id = event.params.id;
            if (!isCallingDevice(event, id)) {
                return ApiProblem.forbidden('Only the device itself reads its inbox');
            }
            const result = await listDeviceInbox(id!);
            if (!result.ok) return deviceCommandProblem(result.error);
            return json({ items: result.value }, { headers: { 'Cache-Control': 'no-store' } });
        },

        POST: async (event, ctx) => {
            const id = event.params.id!;

            const idempotencyKey = event.request.headers.get('idempotency-key') ?? undefined;
            if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
                return ApiProblem.validationFailed([
                    { field: 'Idempotency-Key', message: 'Up to 128 letters, digits and _ . : -' },
                ]);
            }

            return sendDeviceCommandForEvent(
                event,
                id,
                ctx.input!.body as DeviceCommandRequest,
                idempotencyKey,
            );
        },
    },
});

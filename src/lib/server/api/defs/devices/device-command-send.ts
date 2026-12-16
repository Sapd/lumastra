// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Send one command to a device on behalf of the request's user.
 *
 * This is the body of `POST /devices/{id}/commands`, in one place so that the
 * assistant's "play on another device" action sends through exactly the same
 * path: the same control-access check (own device, or a grant from its owner),
 * the same media and Live TV checks, the same rate limit and idempotency.
 *
 * @module server/api/defs/devices/device-command-send
 */

import { json, type RequestEvent } from '@sveltejs/kit';
import { ApiProblem } from '$lib/server/api/problem.js';
import { getDb } from '$lib/server/database/connection.js';
import type { DeviceCommandRequest } from '$lib/schemas/device-commands.js';
import {
    beginIdempotentSend,
    sendDeviceCommand,
    type IdempotencyClaim,
} from '$lib/server/services/device-commands.service.js';
import { Logger } from '$lib/server/utils/logger.js';
import { toUserId } from '$lib/shared/user-id.js';
import { deviceCommandChecks } from '$lib/server/services/device-command-checks.js';
import { externalProviderFor } from '$lib/server/services/external-remote-targets.js';
import {
    commandSenderFor,
    deviceCommandProblem,
    unknownDevice,
    verifyDeviceControlAccess,
} from './device-access.js';

const logger = Logger.for('DeviceCommandsDef');

/**
 * @param id the target device session id
 * @param request an already validated command
 * @returns the HTTP response of the command endpoint (202 accepted, 200 for an
 *   idempotent replay, or a problem response)
 */
export async function sendDeviceCommandForEvent(
    event: RequestEvent,
    id: string,
    request: DeviceCommandRequest,
    idempotencyKey?: string,
): Promise<Response> {
    const user = event.locals.user!;

    // A remote target that is not a Lumastra device session (a Jellyfin
    // client, id `jf:…`): the provider owns ownership, delivery and answer.
    // It is final on POST (no stored command, nothing to poll or cancel).
    const external = externalProviderFor(id);
    if (external) {
        const sender = await commandSenderFor(event);
        let claim: IdempotencyClaim | null = null;
        if (idempotencyKey) {
            const begun = await beginIdempotentSend({
                userId: sender.userId,
                key: idempotencyKey,
                deviceSessionId: id,
                request,
            });
            if (!begun.ok) return deviceCommandProblem(begun.error);
            if ('replay' in begun.value) return json(begun.value.replay, { status: 200 });
            claim = begun.value.claim;
        }
        try {
            const sent = await external.send({
                id,
                user: { userId: String(user.userId), username: user.username },
                request,
                sender,
                checks: deviceCommandChecks({
                    sql: getDb(),
                    userId: user.userId,
                    hasLiveTvPermission: Boolean(user.hasLiveTvPermission),
                    locals: event.locals,
                }),
            });
            if (!sent.ok) {
                await claim?.release();
                return deviceCommandProblem(sent.error);
            }
            await claim?.commit(sent.value);
            return json({ command: sent.value, replayed: false }, { status: 202 });
        } catch (err) {
            await claim?.release();
            logger.warn('External remote target failed', { error: String(err) });
            return ApiProblem.dependencyUnavailable('Remote target unavailable');
        }
    }

    const owned = await verifyDeviceControlAccess(id, String(user.userId));
    if (owned instanceof Response) return owned;
    if (!owned) return unknownDevice();

    const result = await sendDeviceCommand({
        deviceSessionId: id,
        ownerUserId: owned.ownerUserId,
        request,
        sender: await commandSenderFor(event),
        ...(idempotencyKey ? { idempotencyKey } : {}),
        checks: deviceCommandChecks({
            sql: getDb(),
            userId: user.userId,
            ownerUserId: toUserId(owned.ownerUserId),
            hasLiveTvPermission: Boolean(user.hasLiveTvPermission),
            locals: event.locals,
        }),
    });
    if (!result.ok) return deviceCommandProblem(result.error);
    return json(result.value, { status: result.value.replayed ? 200 : 202 });
}

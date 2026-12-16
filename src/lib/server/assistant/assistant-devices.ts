// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The devices the assistant may name and send playback to on behalf of a
 * user: their own, and those whose owner granted them control.
 *
 * It only lists. Sending a command goes through the device-command service,
 * which checks control access again for the user who confirms.
 *
 * @module server/assistant/assistant-devices
 */

import type postgres from 'postgres';
import type { UserContext } from '$lib/server/types.js';
import { listControllableDevices } from '$lib/server/database/queries/device-control-grants.queries.js';
import { getHeartbeats } from '$lib/server/services/device-presence.service.js';
import { getUserDevices } from '$lib/server/services/user-devices.service.js';
import { sanitizeDisplayName } from '$lib/server/utils/display-name.js';

export interface AssistantDevice {
    id: string;
    name: string;
    type: 'tv' | 'mobile' | 'web' | 'unknown';
    online: boolean;
    /** Username of the owner; the caller's own name for their own devices. */
    owner: string;
    own: boolean;
}

const MAX_DEVICES = 40;

function displayName(raw: string | null | undefined): string {
    return (raw ? sanitizeDisplayName(raw, 64) : '') || 'Unnamed device';
}

export async function listAssistantDevices(
    sql: postgres.Sql,
    user: UserContext,
): Promise<AssistantDevice[]> {
    const [own, granted] = await Promise.all([
        getUserDevices(sql, user.userId, { withPresence: true }),
        listControllableDevices.all(sql, { granteeUserId: String(user.userId) }),
    ]);
    const heartbeats = await getHeartbeats(granted.map((row) => row.device_session_id));
    const devices: AssistantDevice[] = [
        ...own.map((device): AssistantDevice => ({
            id: device.deviceSessionId,
            name: displayName(device.deviceName),
            type: device.deviceType ?? 'unknown',
            online: device.isOnline,
            owner: user.username,
            own: true,
        })),
        ...granted.map((row): AssistantDevice => {
            const heartbeat = heartbeats.get(row.device_session_id);
            return {
                id: row.device_session_id,
                name: displayName(row.device_name),
                type: heartbeat?.deviceType ?? 'unknown',
                online: Boolean(heartbeat),
                owner: sanitizeDisplayName(row.owner_username, 64),
                own: false,
            };
        }),
    ];
    const seen = new Set<string>();
    return devices
        .filter((device) => (seen.has(device.id) ? false : (seen.add(device.id), true)))
        .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
        .slice(0, MAX_DEVICES);
}

/**
 * Find the device the user meant: by id, else by name (case-insensitive,
 * exact first, then "contains"). Several matches are returned as they are so
 * the caller can ask which one.
 */
export function matchDevices(
    devices: readonly AssistantDevice[],
    wanted: string,
): AssistantDevice[] {
    const needle = wanted.trim().toLowerCase();
    if (!needle) return [];
    const byId = devices.filter((d) => d.id === wanted.trim());
    if (byId.length > 0) return byId;
    const exact = devices.filter((d) => d.name.toLowerCase() === needle);
    if (exact.length > 0) return exact;
    return devices.filter((d) => d.name.toLowerCase().includes(needle));
}

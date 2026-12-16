// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// POST /api/admin/arr-requests/{id}/approve — approve a pending Seerr request (admin only, internal surface)
import { mount } from '$lib/server/api/mount.js';
import { approveDef } from '$lib/server/api/defs/admin/arr-request-decision.js';

export const { POST } = mount(approveDef, { surface: 'internal' });

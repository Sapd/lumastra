// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// GET /api/admin/arr-requests — Seerr requests waiting for a decision (admin only, internal surface)
import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/admin/arr-requests.js';

export const { GET } = mount(def, { surface: 'internal' });

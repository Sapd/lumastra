// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// GET /api/admin/arr-requests/{id}/options — what Seerr offers when approving a request (admin only, internal surface)
import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/admin/arr-request-options.js';

export const { GET } = mount(def, { surface: 'internal' });

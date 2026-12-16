// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// GET /api/admin/language-report — titles lacking a wanted audio/subtitle language (admin only, internal surface)
import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/admin/language-report.js';

export const { GET } = mount(def, { surface: 'internal' });

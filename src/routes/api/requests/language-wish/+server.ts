// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// GET/PUT/DELETE /api/requests/language-wish — per-title audio/subtitle language wish (internal surface)
import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/requests/language-wish.js';

export const { GET, PUT, DELETE } = mount(def, { surface: 'internal' });

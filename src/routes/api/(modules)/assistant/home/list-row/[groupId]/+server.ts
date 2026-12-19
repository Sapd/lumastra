// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// GET /api/assistant/home/list-row/[groupId]: one pill of the homepage box's list row (web only).
import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/assistant/home-list-row.js';

export const { GET } = mount(def, { surface: 'internal' });

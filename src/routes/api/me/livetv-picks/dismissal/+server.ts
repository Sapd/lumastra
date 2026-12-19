// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// PUT /api/me/livetv-picks/dismissal — stop suggesting one airing.
import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/me/livetv-pick-dismissal.js';

export const { PUT } = mount(def, { surface: 'internal' });

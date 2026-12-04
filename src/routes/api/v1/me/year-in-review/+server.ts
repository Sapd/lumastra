// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// GET /api/v1/me/year-in-review — the current user's year in review.
import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/stats/year-in-review.js';

export const { GET } = mount(def, { surface: 'v1' });

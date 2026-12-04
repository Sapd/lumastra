// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// PUT /api/v1/me/year-in-review/dismissal — "Don't show again" for a year.
import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/stats/year-in-review-dismissal.js';

export const { PUT } = mount(def, { surface: 'v1' });

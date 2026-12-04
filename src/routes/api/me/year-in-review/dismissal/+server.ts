// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// PUT /api/me/year-in-review/dismissal — web client mount of the v1 endpoint.
import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/stats/year-in-review-dismissal.js';

export const { PUT } = mount(def, { surface: 'internal' });

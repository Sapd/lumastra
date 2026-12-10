// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/user/series-preferences/[seriesId].js';
export const { GET, PUT } = mount(def, { surface: 'internal' });

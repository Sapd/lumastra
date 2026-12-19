// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { z } from 'zod';
import { apiGet, apiPut } from './client.js';
import { LiveTvPicksResponseSchema } from '$lib/schemas/livetv-picks.js';

/** Live TV picks for the home page (see GET /api/v1/me/livetv-picks). */
export function getLiveTvPicks() {
    return apiGet('/api/me/livetv-picks', LiveTvPicksResponseSchema);
}

/** "Not interested" in this airing, on every device. */
export function dismissLiveTvPick(titleKey: string, start: string) {
    return apiPut('/api/me/livetv-picks/dismissal', z.null(), { titleKey, start });
}

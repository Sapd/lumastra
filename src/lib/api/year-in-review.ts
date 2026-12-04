// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { z } from 'zod';
import { apiGet, apiPut } from './client.js';
import { YearInReviewResponseSchema } from '$lib/schemas/year-in-review.js';

/** The current user's year in review (see GET /api/v1/me/year-in-review). */
export function getYearInReview() {
    return apiGet('/api/me/year-in-review', YearInReviewResponseSchema);
}

/** "Don't show again" for that year, on every device. */
export function dismissYearInReview(year: number) {
    return apiPut('/api/me/year-in-review/dismissal', z.null(), { year });
}

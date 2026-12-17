// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { config } from '../config.js';
import { isUnrestricted } from '../database/queries/builders/media-access-boundary.js';
import type { MediaAccessBoundary } from '../database/queries/builders/media-access-boundary.js';

/**
 * Mirrors `/api/calendar` and `check_availability`: the arr gap-fill rows are
 * read only when the operator shows unavailable media AND the caller is
 * unrestricted (the calendar query re-checks the second half itself).
 */
export function calendarIncludesMonitored(access: MediaAccessBoundary): boolean {
    return config.SHOW_UNAVAILABLE_MEDIA && isUnrestricted(access);
}

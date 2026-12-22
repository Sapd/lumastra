// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { z } from 'zod';

/** Season and episode lists hide titles without a file unless the caller asks for them. */
export const AvailabilityQuerySchema = z.object({
    availability: z.enum(['available', 'all']).default('available').meta({
        description:
            '`available` (default) lists only what can be played. `all` also lists episodes without a file, such as upcoming ones, and the seasons that hold them.',
    }),
});

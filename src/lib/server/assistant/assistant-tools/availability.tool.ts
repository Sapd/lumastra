// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `check_availability`: is a named title here, can it be requested, and when
 * do upcoming episodes air (the former get_upcoming_releases).
 *
 * @module server/assistant/assistant-tools/availability.tool
 */

import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';
import {
    checkAvailabilityMergedArgsSchema,
    type CheckAvailabilityMergedArgs,
} from '../../../schemas/assistant-merged-tools.js';
import { checkAvailabilityTool } from './check-availability.tool.js';
import { getUpcomingReleasesTool } from './get-upcoming-releases.tool.js';
import { notAvailable } from './merged-helpers.js';
import type { AssistantTool, AssistantToolContext, AssistantToolExecuteResult } from './types.js';

export interface CheckAvailabilityCaps {
    /**
     * The caller may see the release calendar. `GET /api/calendar` refuses
     * age-restricted profiles outright, and that refusal is the age control on
     * this data: upcoming episodes have no files and no library group.
     */
    calendar: boolean;
    /** "Only my shows" may read the caller's history (false on a shared surface). */
    personal: boolean;
}

export function buildCheckAvailabilityTool(
    caps: CheckAvailabilityCaps,
): AssistantTool<CheckAvailabilityMergedArgs> {
    return {
        name: ASSISTANT_TOOL_NAMES.CHECK_AVAILABILITY,
        description: `Is ONE named title in the library, and can it be watched or requested? Use this, not search_media, for "do we have X".${
            caps.calendar
                ? ' upcoming:true lists upcoming EPISODE air dates (about 90 days ahead). There are no movie release dates, and a series without dates has none known: never supply one from memory.'
                : ''
        }`,
        argsSchema: checkAvailabilityMergedArgsSchema,

        async execute(
            args: CheckAvailabilityMergedArgs,
            ctx: AssistantToolContext,
        ): Promise<AssistantToolExecuteResult> {
            if (args.upcoming) {
                if (!caps.calendar) {
                    return notAvailable('Upcoming release dates are not available here.');
                }
                return getUpcomingReleasesTool.execute(
                    {
                        days: args.days,
                        series: args.title,
                        onlyMyShows: caps.personal ? args.onlyMyShows : undefined,
                    },
                    ctx,
                );
            }
            if (!args.title) {
                return {
                    summaryForModel: JSON.stringify({
                        ok: false,
                        reason: 'missing_title',
                        note: 'Pass a title, or upcoming:true for upcoming episodes.',
                    }),
                };
            }
            return checkAvailabilityTool.execute({ title: args.title, year: args.year }, ctx);
        },
    };
}

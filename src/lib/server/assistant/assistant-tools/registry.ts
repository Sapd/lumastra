// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Registry of assistant tools exposed to the model.
 *
 * Tools are added here only after their implementation + unit test have been
 * reviewed and checkpointed, so `main` always compiles with a coherent tool
 * set. The dispatch loop and OpenAI tool definitions are both derived from
 * whatever this returns.
 *
 * @module server/assistant/assistant-tools/registry
 */

import type { AssistantTool } from './types.js';
import { ASSISTANT_TOOL_NAMES as N } from '../../../schemas/assistant-tools.js';
import { searchMediaTool } from './search-media.tool.js';
import { buildSearchMusicTool } from './music.tool.js';
import { buildSearchBooksTool } from './books.tool.js';
import { buildGetDetailsTool } from './details.tool.js';
import { similarToTool } from './similar-to.tool.js';
import { getRecommendationsTool } from './get-recommendations.tool.js';
import { buildGetHistoryTool } from './history.tool.js';
import { getListsTool } from './lists.tool.js';
import { tvGuideTool } from './tv-guide.tool.js';
import { buildCheckAvailabilityTool } from './availability.tool.js';
import { buildSeriesProgressTool } from './series-progress.tool.js';
import { buildWatchPlanTool } from './build-watch-plan.tool.js';
import { listPeopleAndDevicesTool } from './people-devices.tool.js';
import { getActiveStreamsTool } from './get-active-streams.tool.js';
import { buildShowCardsTool, type CardBuilder } from './show-cards.tool.js';
import { suggestFollowupsTool } from './suggest-followups.tool.js';
import { buildAppHelpTool, type AppHelpOptions } from './app-help.tool.js';
import { buildPlayTool } from './play.tool.js';
import { editWatchlistTool } from './edit-watchlist.tool.js';
import { markWatchedItemsTool } from './mark-watched-items.tool.js';
import { setRatingMergedTool } from './rate.tool.js';
import { createRequestTool } from './create-request.tool.js';

/**
 * Tools that read only the access-scoped catalogue — nothing about WHO is
 * asking. These are the ONLY tools offered on a shared surface (the plugin
 * `ctx.ai` bridge, whose answer is published to a room other people read and
 * whose prompt includes text other people wrote). Everything else — personal
 * reads (history, lists, taste-based picks), cross-user reads, operational
 * reads, the UI tools and every write — is deliberately absent, and a tool
 * missing from this set is excluded, so a new tool is private until someone
 * lists it here.
 *
 * Several of these are merged tools with a personal branch (`search_music`
 * top/picks, `get_details` episode progress, `check_availability` "my shows").
 * On a shared surface they are BUILT with that branch switched off, see
 * `buildAssistantTools`; being in this set does not expose the branch.
 *
 * `shared-surface.test.ts` enumerates every tool name against this set.
 */
export const SHARED_SURFACE_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
    N.SEARCH_MEDIA,
    N.SEARCH_MUSIC,
    N.SEARCH_BOOKS,
    N.GET_DETAILS,
    N.SIMILAR_TO,
    N.TV_GUIDE,
    N.CHECK_AVAILABILITY,
]);

/**
 * Per-request capability gates. Tools that expose data behind a feature flag or
 * an access boundary (Live TV visibility, optional integrations) are only
 * included when the caller is actually allowed to use them, so the model never
 * sees — and therefore cannot call — a tool that would return "not available".
 */
export interface BuildAssistantToolsOptions {
    /** Caller may view Live TV — gates `tv_guide`. */
    liveTvAllowed?: boolean;
    /** Audiobookshelf configured — audiobook branch of `search_books` and `get_history`. */
    audiobooksEnabled?: boolean;
    /** Kavita configured — book branch of `search_books`. */
    booksEnabled?: boolean;
    /** Caller may view active streams — gates `get_active_streams`. */
    streamsViewable?: boolean;
    /**
     * Caller may view the release calendar — the `upcoming` branch of
     * `check_availability`.
     *
     * Mirrors `GET /api/calendar`, which 403s age-restricted profiles outright.
     * That refusal is the ACTUAL age control on this data, not the access
     * boundary: upcoming episodes have no files and no library group, and
     * `buildLibraryAccessFilter` treats a file-less row as visible to everyone,
     * so the library axis is a no-op on every row the calendar returns.
     *
     * `runAssistant` already throws `AiUnavailableError` for an age-restricted
     * principal, so this gate cannot currently be false on the live path — it
     * exists so that a future caller which skips that check does not silently
     * inherit the calendar, and so the decision is greppable next to the data
     * it protects.
     */
    calendarViewable?: boolean;
    /** Operator enabled social sharing and caller may use social assistant data. */
    socialWatchHistoryViewable?: boolean;
    /** Personal stats enabled — the dashboard behind `get_history` kind "stats". */
    personalStatsEnabled?: boolean;
    /** CLAP text-to-sound search configured (`features.textToSound`) — `search_music` mode "vibe". */
    textToSoundEnabled?: boolean;
    /**
     * Operator enabled `FEATURE_ASSISTANT_WRITES` AND this run may mutate user
     * state — gates `edit_watchlist`, `mark_watched`, `set_rating` and `play`.
     *
     * False for the plugin `ctx.ai` bridge, and the tools are then ABSENT rather
     * than refusing: nothing stops a plugin's prompt from steering the model
     * into rating or watchlisting against the viewer's real account, and a tool
     * the model cannot see is a stronger guarantee than one that says no.
     */
    writeActionsEnabled?: boolean;
    /**
     * Caller may submit media requests AND request management is configured —
     * gates `create_request`.
     *
     * Separate from `writeActionsEnabled` because it is a different capability
     * with a different blast radius: the other four change rows this user owns,
     * this one files a request with the admin. A user without `hasRequestPermission` must
     * never be OFFERED it.
     */
    requestWritesEnabled?: boolean;
    /**
     * The answer is shown to people other than the asker, or the prompt carries
     * text other people wrote (plugin `ctx.ai` bridge). Restricts the list to
     * {@link SHARED_SURFACE_TOOL_NAMES}, whatever the other gates say.
     */
    sharedSurface?: boolean;
    /**
     * Device remote control is enabled — gates `list_people_and_devices` and
     * the device branch of `play` (both also need `writeActionsEnabled`).
     */
    devicesEnabled?: boolean;
    /**
     * Turns scoped rows into client cards. When given (and the surface is not
     * shared), the UI tools `show_cards`, `suggest_followups` and `app_help`
     * are offered. The plugin bridge has no client to render them.
     */
    cardBuilder?: CardBuilder;
    /**
     * What this caller may use, for `app_help` (offered with the other UI tools,
     * since its answer carries a button). Absent: only the topics that need no
     * feature or permission.
     */
    appHelp?: AppHelpOptions;
}

/**
 * Build the ordered list of tools the assistant may call. Order is the order
 * the model sees them in the `tools` array (search first — it's primary).
 *
 * A tool, or one branch of a merged tool, that the caller may not use is
 * absent rather than refusing: the model never sees — and therefore cannot
 * call — something that would only answer "not available".
 */
export function buildAssistantTools(opts: BuildAssistantToolsOptions = {}): AssistantTool[] {
    const personal = !opts.sharedSurface;
    const tools: AssistantTool[] = [
        searchMediaTool,
        similarToTool,
        buildGetDetailsTool({ personal }),
        buildCheckAvailabilityTool({ calendar: Boolean(opts.calendarViewable), personal }),
        buildSeriesProgressTool({
            ui: Boolean(opts.cardBuilder),
            calendar: Boolean(opts.calendarViewable),
        }),
        getRecommendationsTool,
        buildWatchPlanTool,
        buildGetHistoryTool({
            audiobooks: Boolean(opts.audiobooksEnabled),
            personalStats: Boolean(opts.personalStatsEnabled),
            shared: Boolean(opts.socialWatchHistoryViewable),
        }),
        getListsTool,
        buildSearchMusicTool({ vibe: Boolean(opts.textToSoundEnabled), personal }),
    ];

    if (opts.audiobooksEnabled || opts.booksEnabled) {
        tools.push(
            buildSearchBooksTool({
                audiobooks: Boolean(opts.audiobooksEnabled),
                books: Boolean(opts.booksEnabled),
            }),
        );
    }
    if (opts.liveTvAllowed) {
        tools.push(tvGuideTool);
    }
    if (opts.streamsViewable) {
        tools.push(getActiveStreamsTool);
    }
    if (opts.cardBuilder) {
        tools.push(
            buildShowCardsTool(opts.cardBuilder),
            suggestFollowupsTool,
            buildAppHelpTool(opts.appHelp ?? { gates: {} }),
        );
    }
    // WRITE-CLASS TOOLS last: they are the least-used tools and the ones the
    // model should reach for only on an explicit instruction.
    if (opts.writeActionsEnabled) {
        const devices = Boolean(opts.devicesEnabled);
        if (devices) tools.push(listPeopleAndDevicesTool);
        tools.push(
            buildPlayTool({ devices }),
            editWatchlistTool,
            markWatchedItemsTool,
            setRatingMergedTool,
        );
    }
    if (opts.writeActionsEnabled && opts.requestWritesEnabled) {
        tools.push(createRequestTool);
    }

    if (opts.sharedSurface) {
        return tools.filter((t) => SHARED_SURFACE_TOOL_NAMES.has(t.name));
    }
    return tools;
}

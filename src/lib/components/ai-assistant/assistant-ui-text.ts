// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * User-facing text for the assistant's UI blocks, tool status lines and the
 * homepage chips, in the user's language.
 *
 * The server sends structure (a kind, titles, a device name), never the
 * sentence: what a confirmation card says is composed here from message
 * strings. Titles and names are library data and are only ever interpolated
 * as text.
 */

import * as m from '$lib/paraglide/messages.js';
import { NAVIGATE_ROUTES } from '$lib/schemas/assistant-merged-tools.js';
import {
    ASSISTANT_DIALOG_HREFS,
    ASSISTANT_DIALOG_IDS,
    type AssistantChangeBlock,
    type AssistantDialogId,
    type AssistantPendingActionBlock,
    type HomeChip,
} from '$lib/schemas/assistant-ui.js';

const TITLES_SHOWN = 5;

/** "A, B, C +2" — a card names a few titles, not twenty. */
export function titleList(titles: readonly string[]): string {
    if (titles.length <= TITLES_SHOWN) return titles.join(', ');
    return `${titles.slice(0, TITLES_SHOWN).join(', ')} +${titles.length - TITLES_SHOWN}`;
}

/** What a pending action will do when the user confirms it. */
export function pendingActionText(block: AssistantPendingActionBlock): string {
    const titles = titleList(block.display.titles);
    switch (block.kind) {
        case 'watchlist':
            return block.display.op === 'remove'
                ? m.assistant_action_watchlist_remove({ titles })
                : m.assistant_action_watchlist_add({ titles });
        case 'mark_watched':
            return block.display.watched === false
                ? m.assistant_action_mark_unwatched({ titles })
                : m.assistant_action_mark_watched({ titles });
        case 'set_rating':
            return block.display.rating == null
                ? m.assistant_action_rate_remove({ titles })
                : m.assistant_action_rate({ titles, rating: block.display.rating });
        case 'create_request':
            return m.assistant_action_request({ titles });
        case 'play_on_device':
            return m.assistant_action_play_on({ titles, device: block.display.device ?? '' });
        default:
            return block.summary;
    }
}

/** What a direct change did. */
export function changeText(block: AssistantChangeBlock): string {
    const titles = titleList(block.display.titles);
    switch (block.kind) {
        case 'watchlist':
            return block.display.op === 'remove'
                ? m.assistant_change_watchlist_removed({ titles })
                : m.assistant_change_watchlist_added({ titles });
        case 'mark_watched':
            return block.display.watched === false
                ? m.assistant_change_marked_unwatched({ titles })
                : m.assistant_change_marked_watched({ titles });
        case 'set_rating':
            return m.assistant_change_rated({ titles, rating: block.display.rating ?? 0 });
        default:
            return block.summary;
    }
}

/** A localized "doing X…" line for a tool the assistant is running. */
export function toolStatusLabel(tool: string): string {
    switch (tool) {
        case 'search_media':
        case 'search_library':
            return m.assistant_status_search_library();
        case 'similar_to':
            return m.assistant_status_similar_to();
        case 'get_recommendations':
        case 'build_watch_plan':
            return m.assistant_status_get_recommendations();
        case 'check_availability':
            return m.assistant_status_check_availability();
        case 'get_details':
            return m.assistant_status_get_details();
        case 'tv_guide':
        case 'whats_on_tv':
            return m.assistant_status_whats_on_tv();
        case 'search_music':
            return m.assistant_status_search_music();
        case 'get_history':
        case 'get_watch_history':
            return m.assistant_status_get_watch_history();
        case 'get_lists':
            return m.assistant_status_get_lists();
        case 'list_people_and_devices':
            return m.assistant_status_devices();
        case 'play':
        case 'edit_watchlist':
        case 'mark_watched':
        case 'set_rating':
        case 'create_request':
            return m.assistant_status_preparing_action();
        default:
            return m.assistant_status_generic();
    }
}

/** The text of a homepage chip; clicking the chip sends exactly this. */
export function chipLabel(chip: HomeChip): string {
    if (chip.kind === 'ai' || chip.kind === 'resolved') return chip.text;
    if (chip.kind === 'fixed') {
        switch (chip.key) {
            case 'tv_tonight':
                return m.home_assistant_chip_tv_tonight();
            case 'surprise_me':
                return m.home_assistant_chip_surprise_me();
            case 'request_something':
                return m.home_assistant_chip_request_something();
            case 'what_to_watch':
                return m.home_assistant_chip_what_to_watch();
        }
    }
    switch (chip.template) {
        case 'continue':
            return m.home_assistant_chip_continue({ title: chip.title ?? '' });
        case 'similar':
            return m.home_assistant_chip_similar({ title: chip.title ?? '' });
        case 'new_this_week':
            return m.home_assistant_chip_new_this_week();
        case 'list_new':
            return m.home_assistant_chip_list_new({ list: chip.title ?? '' });
    }
}

const NAVIGABLE: ReadonlySet<string> = new Set(NAVIGATE_ROUTES);

/**
 * The client's own check of a link the assistant offers. The server already
 * restricts both; a block is still data, and a page must not follow a link
 * because a block said so.
 */
export function isSafeAssistantHref(action: 'play' | 'navigate', href: string): boolean {
    if (action === 'navigate') return NAVIGABLE.has(href);
    return /^\/watch\/[A-Za-z0-9%._:-]{1,200}$/.test(href);
}

const DIALOGS: ReadonlySet<string> = new Set(ASSISTANT_DIALOG_IDS);

/** The client's own check of a dialog id: only the whitelisted ones open anything. */
export function isSafeAssistantDialog(dialog: string): dialog is AssistantDialogId {
    return DIALOGS.has(dialog);
}

/** The page that opens a whitelisted dialog (a fixed deep link, never model text). */
export function assistantDialogHref(dialog: AssistantDialogId): string {
    return ASSISTANT_DIALOG_HREFS[dialog];
}

/** Button text of "open this dialog": the name the dialog's own entry point has. */
export function dialogButtonLabel(dialog: AssistantDialogId): string {
    switch (dialog) {
        case 'jellyfin_connect':
            return m.settings_connections_connect_client();
        case 'subsonic_connect':
            return m.settings_connections_connect_music();
    }
}

/** Button text of "open this page", with the page's own name where it has one. */
export function pageButtonLabel(href: string): string {
    const names: Record<string, () => string> = {
        '/': m.nav_home,
        '/browse': m.nav_browse,
        '/music': m.nav_music,
        '/livetv': m.nav_livetv,
        '/audiobooks': m.nav_audiobooks,
        '/playlists': m.nav_playlists,
        '/my-stats': m.footer_my_stats,
        '/settings': m.footer_settings,
        '/settings/account': m.settings_section_account,
        '/settings/sessions': m.settings_section_sessions,
        '/settings/connections': m.settings_section_connections,
        '/settings/display': m.settings_section_display,
        '/settings/privacy': m.settings_section_privacy,
        '/settings/assistant': m.settings_section_assistant,
        '/settings/playback': m.settings_section_playback,
        '/settings/subtitles': m.settings_section_subtitles,
        '/device': m.device_authorize_title,
    };
    const name = names[href];
    return m.assistant_open_page({ page: name ? name() : href });
}

/**
 * The id the player should open for a card, when its Play link names ANOTHER
 * item than the card's own id: an episode card carries the series' ids, and its
 * `/watch/<episode id>` link is the player for the episode. Null: no (safe)
 * link, or it names the card's own item, so the caller plays the card's key.
 */
export function playTargetOverride(
    actionUrl: string | undefined,
    cardId: string | undefined,
): string | null {
    if (!actionUrl || !isSafeAssistantHref('play', actionUrl)) return null;
    const target = decodeURIComponent(actionUrl.slice('/watch/'.length));
    return target !== cardId ? target : null;
}

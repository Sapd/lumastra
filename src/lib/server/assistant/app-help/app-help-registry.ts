// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The curated "how do I do this in the app" topics behind the assistant's
 * `app_help` tool. Code, no database.
 *
 * Every step names a control by the SAME message string the component shows
 * (`m.settings_playback_audio_default`, ...), resolved in the answer language,
 * so the model repeats the words the user will actually see. The step text
 * around the labels is plain English for the model, which writes the answer
 * in the user's language. Nothing here describes a control that does not
 * exist: when a screen changes, change its topic with it.
 *
 * A topic is offered only when the caller can use it: its `available` check
 * reads the feature flags and the caller's permissions (`AppHelpGates`). A
 * topic the caller cannot use is absent, not refused: the model never sees it.
 *
 * @module server/assistant/app-help/app-help-registry
 */

import * as m from '$lib/paraglide/messages.js';
import { appPath } from '$lib/shared/api-urls.js';
import type { AssistantDialogId } from '$lib/schemas/assistant-ui.js';

export type HelpLocale = 'en' | 'de';

/** What the caller may use. Every flag defaults to off. */
export interface AppHelpGates {
    jellyfinCompat?: boolean;
    subsonicCompat?: boolean;
    deviceAuth?: boolean;
    /** Series calendar on: the feature flag AND the caller may view it. */
    calendar?: boolean;
    /** Caller may view Live TV (flag and permission). */
    liveTv?: boolean;
    watchTogether?: boolean;
    /** Caller may file requests and request management is configured. */
    requests?: boolean;
    /** The caller may download original files (switch, permission, group). */
    downloads?: boolean;
    assistantKnowledge?: boolean;
    audiobooks?: boolean;
    playlists?: boolean;
    personalStats?: boolean;
}

export interface HelpContext {
    locale: HelpLocale;
    username: string;
    /** `PUBLIC_BASE_URL` without a trailing slash, '' when unset. */
    publicBaseUrl: string;
}

export type HelpAction =
    { kind: 'navigate'; href: string } | { kind: 'dialog'; dialog: AssistantDialogId };

export interface HelpTopic {
    id: string;
    /** A few words for the model: when to pick this topic. */
    summary: string;
    /** Extra words (English and German) a question about it may use; matched with the id and summary. */
    keywords: string;
    available(gates: AppHelpGates): boolean;
    /** Numbered by the tool. Labels are quoted from the UI. */
    steps(ctx: HelpContext): string[];
    action?: HelpAction;
}

/** Message functions take (params, options); only the locale option is used here. */
const loc = (ctx: HelpContext): { locale: HelpLocale } => ({ locale: ctx.locale });
const q = (label: string): string => `"${label}"`;

/** "Settings > Playback" opening step. */
function openSection(ctx: HelpContext, section: string): string {
    const o = loc(ctx);
    return `Open the account menu (your avatar), choose ${q(m.footer_settings({}, o))}, then the ${q(section)} section.`;
}

/**
 * The address a Jellyfin or Subsonic app needs. The Jellyfin dialog shows
 * `PUBLIC_BASE_URL` + `/j`, or the address of the page the user is on when it
 * is unset; the server cannot see the second, so it names it in words.
 */
export function serverAddress(ctx: HelpContext, path: '/j' | '/subsonic'): string {
    return ctx.publicBaseUrl
        ? `${ctx.publicBaseUrl}${path}`
        : `<the address you use to open Lumastra in the browser>${appPath(path)}`;
}

const always = (): boolean => true;

export const HELP_TOPICS: readonly HelpTopic[] = [
    {
        id: 'jellyfin_app',
        keywords: 'swiftfin findroid infuse client server address quick connect verbinden',
        summary: 'connect a Jellyfin app (Swiftfin, Findroid, ...): server address and sign-in',
        available: (g) => g.jellyfinCompat === true,
        action: { kind: 'dialog', dialog: 'jellyfin_connect' },
        steps: (ctx) => {
            const o = loc(ctx);
            const dialog = q(m.settings_connections_connect_client({}, o));
            return [
                `Lumastra speaks the Jellyfin protocol at its /j address, so any Jellyfin app can connect. ${m.jellyfin_connect_setup_step1({}, o)}.`,
                `Add a server and enter this address, with the /j at the end: ${serverAddress(ctx, '/j')}${ctx.publicBaseUrl ? '' : ' Give no example address or port: tell the user to use the address they open Lumastra with, plus /j.'}`,
                `Sign in with Quick Connect (easiest) or with your username (${ctx.username}) and a client password.`,
                `Quick Connect: choose Quick Connect in the app, it shows a 6-digit code. In Lumastra open ${dialog} (Settings > ${q(m.settings_section_connections({}, o))}, or the button on the home page), type the code under ${q(m.jellyfin_connect_quick_connect_label({}, o))} and press ${q(m.jellyfin_connect_approve({}, o))}.`,
                `Password instead (${m.jellyfin_connect_password_fallback_hint({}, o)}): in the same dialog, under ${q(m.jellyfin_connect_client_password_label({}, o))}, press ${q(m.jellyfin_connect_generate_password({}, o))} and use that password with your username in the app. ${q(m.jellyfin_connect_reset_password({}, o))} issues a new one.`,
            ];
        },
    },
    {
        id: 'music_app',
        keywords: 'subsonic opensubsonic symfonium dsub client server token musik verbinden',
        summary: 'connect a Subsonic / OpenSubsonic music app (Symfonium, DSub, ...)',
        available: (g) => g.subsonicCompat === true,
        action: { kind: 'dialog', dialog: 'subsonic_connect' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                `Open ${q(m.settings_connections_connect_music({}, o))} (Settings > ${q(m.settings_section_connections({}, o))}); the dialog is called ${q(m.subsonic_connect_title({}, o))}.`,
                `Press ${q(m.subsonic_connect_generate_token_button({}, o))} if there is no ${q(m.subsonic_connect_access_token_label({}, o))} yet (${q(m.subsonic_connect_reset_token_button({}, o))} issues a new one).`,
                `${q(m.subsonic_connect_classic_clients_heading({}, o))} (${m.subsonic_connect_classic_clients_examples({}, o)}): server ${serverAddress(ctx, '/subsonic')}; ${m.subsonic_connect_step_username({}, o)}; ${m.subsonic_connect_step_password({}, o)}.`,
                `${q(m.subsonic_connect_opensubsonic_clients_heading({}, o))} (${m.subsonic_connect_opensubsonic_clients_examples({}, o)}): server ${serverAddress(ctx, '/subsonic')}; ${m.subsonic_connect_step_apikey({}, o)}.`,
            ];
        },
    },
    {
        id: 'tv_signin',
        keywords: 'tv fernseher device gerät code login anmelden authorize apple android',
        summary: 'sign a TV or another device in with a code shown on that device',
        available: (g) => g.deviceAuth === true,
        action: { kind: 'navigate', href: '/device' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                'On the TV or device choose to sign in with a code. It shows a code and the address of the sign-in page.',
                `On your phone or computer, signed in to Lumastra, open that address (the /device page${ctx.publicBaseUrl ? `, ${ctx.publicBaseUrl}${appPath('/device')}` : ''}).`,
                `The page ${q(m.device_authorize_title({}, o))} shows the ${q(m.device_code_label({}, o))}. Check it matches the one on the device, then press ${q(m.device_authorize({}, o))} (${q(m.device_deny({}, o))} refuses).`,
            ];
        },
    },
    {
        id: 'subtitles',
        keywords: 'untertitel captions language sprache forced appearance',
        summary: 'subtitle language, subtitles on by default, subtitle look',
        available: always,
        action: { kind: 'navigate', href: '/settings/subtitles' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                openSection(ctx, m.settings_section_subtitles({}, o)),
                `${q(m.settings_subtitles_default_language_label({}, o))} picks the language; ${q(m.settings_subtitles_show_label({}, o))} starts videos with subtitles on; ${q(m.settings_subtitles_forced_label({}, o))} shows signs and foreign-language lines even with subtitles off.`,
                `${q(m.settings_subtitles_appearance_label({}, o))} changes how they look (text subtitles only).`,
            ];
        },
    },
    {
        id: 'audio_language',
        keywords: 'audio ton sprache dub synchro original language',
        summary: 'default audio language, original language instead of the dub',
        available: always,
        action: { kind: 'navigate', href: '/settings/playback' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                openSection(ctx, m.settings_section_playback({}, o)),
                `Under ${q(m.settings_playback_group_audio({}, o))}: ${q(m.settings_playback_audio_default({}, o))} is the language used first. Turn on ${q(m.settings_playback_prefer_original_audio({}, o))} to start on the title's own production language when the file has that track (for example Japanese for anime).`,
            ];
        },
    },
    {
        id: 'playback_quality',
        keywords: 'quality qualität bitrate resolution auflösung buffering data',
        summary: 'video quality, bitrate limit, data use, buffering on a slow connection',
        available: always,
        action: { kind: 'navigate', href: '/settings/playback' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                openSection(ctx, m.settings_section_playback({}, o)),
                `Under ${q(m.settings_playback_group_quality({}, o))} choose ${q(m.settings_quality_auto({}, o))} (lowers the quality when the connection slows down), ${q(m.settings_quality_fixed({}, o))} (never more than the ${q(m.settings_playback_max_bitrate({}, o))} you pick, good for slow or metered connections) or ${q(m.settings_quality_original({}, o))} (the file as it is, best picture, fast connection needed for 4K).`,
                `This is the default; the player also has its own quality control.`,
            ];
        },
    },
    {
        id: 'language',
        keywords:
            'interface oberfläche sprache titles titel descriptions beschreibung german deutsch english',
        summary: 'interface language, language of titles and descriptions',
        available: always,
        action: { kind: 'navigate', href: '/settings/display' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                openSection(ctx, m.settings_section_display({}, o)),
                `Under ${q(m.settings_display_group_language({}, o))}: ${q(m.settings_display_interface_language({}, o))} is the language of the app. ${q(m.settings_metadata_lang_titles_label({}, o))} and ${q(m.settings_metadata_lang_descriptions_label({}, o))} set the language of movie and series titles and descriptions, independent of the app language (${q(m.settings_metadata_lang_follow_app({}, o))} keeps them the same).`,
            ];
        },
    },
    {
        id: 'notifications',
        keywords: 'benachrichtigungen bell glocke alerts push episodes',
        summary: 'notifications: the bell, browser notifications, new-episode alerts per series',
        available: always,
        action: { kind: 'navigate', href: '/settings/display' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                `The bell ${q(m.notifications_bell_label({}, o))} opens the list of notifications; it has ${q(m.notifications_mark_all_read({}, o))} and ${q(m.notifications_clear_all({}, o))}.`,
                `Browser notifications: ${openSection(ctx, m.settings_section_display({}, o))} Under ${q(m.settings_display_notifications({}, o))} turn on ${q(m.settings_display_desktop_notifications_title({}, o))} (${m.settings_display_desktop_notifications_hint({}, o)})`,
                `Per series: open the series and use ${q(m.series_follow_follow({}, o))}; ${q(m.series_follow_not_interested({}, o))} stops alerts for it.`,
            ];
        },
    },
    {
        id: 'privacy',
        keywords: 'privatsphäre datenschutz hide streams share sharing activity',
        summary: 'who sees what I watch: hide my streams, audiobook activity sharing',
        available: always,
        action: { kind: 'navigate', href: '/settings/privacy' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                openSection(ctx, m.settings_section_privacy({}, o)),
                `Under ${q(m.settings_privacy_group_watching({}, o))}: ${q(m.settings_display_hide_my_streams({}, o))} (${m.settings_privacy_hide_streams_hint({}, o)})`,
                `Audiobook activity has its own switch there, ${q(m.settings_audiobook_sharing_title({}, o))}, when audiobooks are set up.`,
            ];
        },
    },
    {
        id: 'assistant_knowledge',
        keywords: 'assistant assistent knowledge wissen forget vergessen know me',
        summary: 'what the assistant knows about me; switch it off or delete lines',
        available: (g) => g.assistantKnowledge === true,
        action: { kind: 'navigate', href: '/settings/assistant' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                openSection(ctx, m.settings_section_assistant({}, o)),
                `The page ${q(m.settings_assistant_title({}, o))} lists what the assistant reads with every question. ${q(m.settings_assistant_enabled_label({}, o))} switches it all off; ${q(m.settings_assistant_delete_line({}, o))} removes one line, ${q(m.settings_assistant_delete_section({}, o))} a section, ${q(m.settings_assistant_restore({}, o))} brings deleted lines back, ${q(m.settings_assistant_forget({}, o))} removes everything saved.`,
            ];
        },
    },
    {
        id: 'calendar',
        keywords: 'kalender episodes release schedule upcoming',
        summary: 'the release calendar of my series (new episodes by day)',
        available: (g) => g.calendar === true,
        action: { kind: 'navigate', href: '/' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                `It is the ${q(m.widget_series_calendar({}, o))} section on the home page.`,
                `It switches between ${q(m.calendar_month({}, o))}, ${q(m.calendar_week({}, o))} and ${q(m.calendar_list({}, o))}; ${q(m.calendar_today({}, o))} jumps back to today.`,
                `If it is missing, it may be switched off for the home page: Settings > ${q(m.settings_section_home({}, o))}.`,
            ];
        },
    },
    {
        id: 'live_tv',
        keywords: 'livetv television guide programm channels sender',
        summary: 'Live TV channels and the TV guide',
        available: (g) => g.liveTv === true,
        action: { kind: 'navigate', href: '/livetv' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                `Open ${q(m.nav_livetv({}, o))} in the navigation. It lists the channels; the ${q(m.livetv_view_guide({}, o))} button shows the programme guide.`,
                `${q(m.livetv_simple_setup_entry({}, o))} on that page sets up a large, simple screen with only chosen channels.`,
            ];
        },
    },
    {
        id: 'watch_together',
        keywords: 'party gemeinsam together sync invite watchparty',
        summary: 'watch a title in sync with others (watch party)',
        available: (g) => g.watchTogether === true,
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                'Start playing the title. In the player, the avatar cluster at the top right opens the watch party panel.',
                `The panel is where a party is started and managed. It offers ${q(m.watch_party_copy_link({}, o))} to invite others; ${q(m.watch_party_public({}, o))} / ${q(m.watch_party_private({}, o))} decides whether it shows in the list of active parties.`,
                `To join, open the invite link, or enter the code in the same panel (${q(m.watch_party_enter_code_placeholder({}, o))}). ${q(m.watch_party_leave({}, o))} leaves.`,
            ];
        },
    },
    {
        id: 'requests',
        keywords: 'request anfrage wunsch order missing library',
        summary: 'request a title that is not in the library',
        available: (g) => g.requests === true,
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                `Open the title and press ${q(m.request({}, o))}. A series asks which seasons.`,
                'You can also ask the assistant to request it; it shows a confirmation card first.',
            ];
        },
    },
    {
        id: 'downloads',
        keywords: 'download herunterladen offline save',
        summary: 'download a movie or episodes to the device',
        available: (g) => g.downloads === true,
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                `Open the title, press the ${q(m.modal_more_actions({}, o))} button and choose ${q(m.downloads_menu_download({}, o))} (series: ${q(m.downloads_menu_series({}, o))}; one season: ${q(m.downloads_menu_season({ season: 1 }, o))}).`,
                `For a series a sheet asks ${q(m.downloads_scope_legend({}, o))}; confirm it with the download button at the bottom. Progress shows in the ${q(m.downloads_panel_title({}, o))} panel.`,
            ];
        },
    },
    {
        id: 'watchlist',
        keywords: 'merkliste later queue save list',
        summary: 'save a title to watch later',
        available: always,
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                `Open the title and press ${q(m.watchlist_add({}, o))} (${q(m.watchlist_remove({}, o))} undoes it).`,
                `The ${q(m.widget_watchlist({}, o))} section on the home page lists them.`,
            ];
        },
    },
    {
        id: 'browse',
        keywords: 'durchsuchen discover genres library',
        summary: 'the Browse page',
        available: always,
        action: { kind: 'navigate', href: '/browse' },
        steps: (ctx) => [`${q(m.nav_browse({}, loc(ctx)))} in the navigation.`],
    },
    {
        id: 'music',
        keywords: 'musik albums artists songs',
        summary: 'the Music page',
        available: always,
        action: { kind: 'navigate', href: '/music' },
        steps: (ctx) => [`${q(m.nav_music({}, loc(ctx)))} in the navigation.`],
    },
    {
        id: 'audiobooks',
        keywords: 'hörbücher audiobook books listen',
        summary: 'the Audiobooks page',
        available: (g) => g.audiobooks === true,
        action: { kind: 'navigate', href: '/audiobooks' },
        steps: (ctx) => [`${q(m.nav_audiobooks({}, loc(ctx)))} in the navigation.`],
    },
    {
        id: 'playlists',
        keywords: 'wiedergabelisten playlist',
        summary: 'my playlists',
        available: (g) => g.playlists === true,
        action: { kind: 'navigate', href: '/playlists' },
        steps: (ctx) => [`${q(m.nav_playlists({}, loc(ctx)))} in the navigation.`],
    },
    {
        id: 'my_stats',
        keywords: 'statistics statistiken stats history viewing',
        summary: 'my watching statistics',
        available: (g) => g.personalStats === true,
        action: { kind: 'navigate', href: '/my-stats' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                `Open the account menu (your avatar) and choose ${q(m.footer_my_stats({}, o))}.`,
            ];
        },
    },
    {
        id: 'sessions',
        keywords: 'sessions geräte devices signed logins active streams',
        summary: 'my signed-in sessions and devices',
        available: always,
        action: { kind: 'navigate', href: '/settings/sessions' },
        steps: (ctx) => {
            const o = loc(ctx);
            return [
                `Open the account menu (your avatar) and choose ${q(m.settings_section_sessions({}, o))}.`,
            ];
        },
    },
];

/** Topics the caller may use, in registry order. */
export function availableTopics(gates: AppHelpGates): HelpTopic[] {
    return HELP_TOPICS.filter((t) => t.available(gates));
}

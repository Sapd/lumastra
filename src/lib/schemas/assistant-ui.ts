// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the assistant can put on screen besides text, shared by server and
 * client: card groups, pending actions the user must confirm, client actions
 * (play, navigate), follow-up chips, and the homepage suggestion chips.
 *
 * The model never writes any of this. A tool returns a block; the server
 * builds its content from rows it read through the caller's access context.
 *
 * @module schemas/assistant-ui
 */

import { z } from 'zod';
import { RecommendedMovieSchema, type RecommendedMovie } from './assistant-types.js';

export const PENDING_ACTION_KINDS = [
    'create_request',
    'play_on_device',
    'watchlist',
    'mark_watched',
    'set_rating',
] as const;
export type PendingActionKind = (typeof PENDING_ACTION_KINDS)[number];

export const AssistantCardsBlockSchema = z.object({
    type: z.literal('cards'),
    layout: z.enum(['carousel', 'list']),
    title: z.string().max(80).optional(),
    items: z.array(RecommendedMovieSchema).max(50),
});

/**
 * What a card needs to say what the action is, in the user's language. The
 * client composes the sentence from these fields; `summary` is the English
 * fallback. Titles and names are library data and are rendered as text only.
 */
export const AssistantActionDisplaySchema = z.object({
    titles: z.array(z.string().max(200)).max(20),
    /** watchlist: add | remove */
    op: z.enum(['add', 'remove']).optional(),
    /** mark_watched */
    watched: z.boolean().optional(),
    /** set_rating: 1-10, or null for "remove the rating" */
    rating: z.number().nullable().optional(),
    /** play_on_device */
    device: z.string().max(80).optional(),
});
export type AssistantActionDisplay = z.infer<typeof AssistantActionDisplaySchema>;

/** An action that runs only when the user clicks its confirm button. */
export const AssistantPendingActionBlockSchema = z.object({
    type: z.literal('pending_action'),
    id: z.string(),
    kind: z.enum(PENDING_ACTION_KINDS),
    summary: z.string().max(200),
    display: AssistantActionDisplaySchema,
    expiresAt: z.number().describe('Epoch milliseconds'),
});

/** A change that already happened, with an optional Undo (a pending action). */
export const AssistantChangeBlockSchema = z.object({
    type: z.literal('change'),
    kind: z.enum(['watchlist', 'mark_watched', 'set_rating']),
    summary: z.string().max(200),
    display: AssistantActionDisplaySchema,
    undoActionId: z.string().optional(),
    undoExpiresAt: z.number().optional(),
});

/**
 * Dialogs the assistant may offer to open. A whitelist, not a free string: the
 * client maps each id to one fixed deep link of its own, so a block can never
 * name a URL. Both dialogs live on Settings > Connections.
 */
export const ASSISTANT_DIALOG_IDS = ['jellyfin_connect', 'subsonic_connect'] as const;
export type AssistantDialogId = (typeof ASSISTANT_DIALOG_IDS)[number];

/** The page that opens each dialog (the `?connect=` deep link Settings already handles). */
export const ASSISTANT_DIALOG_HREFS: Readonly<Record<AssistantDialogId, string>> = {
    jellyfin_connect: '/settings/connections?connect=jellyfin',
    subsonic_connect: '/settings/connections?connect=subsonic',
};

export const AssistantClientActionBlockSchema = z.discriminatedUnion('action', [
    z.object({
        type: z.literal('client_action'),
        action: z.literal('play'),
        href: z.string(),
        title: z.string().max(200),
        /** Navigate without a click. Only set when no tool result preceded the call. */
        auto: z.boolean(),
        /**
         * Set when the server worked out the next episode for the user (the
         * "Continue" button). `href` plays THAT episode; `seriesId` is the
         * series it belongs to. The client composes the label from these.
         */
        continue: z
            .object({
                seriesId: z.string().max(100),
                /** "S1 E4" */
                code: z.string().max(20).optional(),
                episodeTitle: z.string().max(120).optional(),
                /** Resuming mid-episode: whole minutes still to watch. */
                minutesLeft: z.number().int().min(1).max(1000).optional(),
            })
            .optional(),
    }),
    z.object({
        type: z.literal('client_action'),
        action: z.literal('navigate'),
        href: z.string(),
    }),
    z.object({
        type: z.literal('client_action'),
        action: z.literal('open_dialog'),
        dialog: z.enum(ASSISTANT_DIALOG_IDS),
    }),
]);

export const AssistantFollowupsBlockSchema = z.object({
    type: z.literal('followups'),
    chips: z.array(z.string().max(60)).max(4),
});

/**
 * TV guide entries: programme, time and the channels that show it. Built by
 * the server from guide rows; titles and names are feed text, rendered as text
 * only. "Live now" is decided by the client from `start` and `end`.
 */
export const AssistantGuideBlockSchema = z.object({
    type: z.literal('guide'),
    items: z
        .array(
            z.object({
                title: z.string().max(200),
                /** ISO-8601 instants */
                start: z.string(),
                end: z.string(),
                live: z.boolean(),
                /** Probably a repeat or replay (the guide has no such flag; the server infers it). */
                repeat: z.boolean().optional(),
                channels: z
                    .array(
                        z.object({
                            id: z.string(),
                            name: z.string().max(120),
                            logoHref: z.string().max(300).optional(),
                        }),
                    )
                    .max(3),
            }),
        )
        .max(12),
});

/**
 * Episodes of the series the user follows, soonest first ("this week for me").
 * Built by the server from calendar rows; titles are library data, rendered as
 * text only. `day` is already written in the request locale ("heute", "Freitag").
 */
export const AssistantReleasesBlockSchema = z.object({
    type: z.literal('releases'),
    items: z
        .array(
            z.object({
                series: z.string().max(120),
                /** "S2E9" */
                episode: z.string().max(20),
                /** Only a real episode title, never a placeholder. */
                title: z.string().max(120).optional(),
                day: z.string().max(40),
                /** `YYYY-MM-DD` */
                date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
                /** `/watch/<episodeId>`, only when the episode is in the library. */
                href: z.string().max(200).optional(),
            }),
        )
        .max(12),
});

export const AssistantUiBlockSchema = z.union([
    AssistantCardsBlockSchema,
    AssistantGuideBlockSchema,
    AssistantReleasesBlockSchema,
    AssistantPendingActionBlockSchema,
    AssistantChangeBlockSchema,
    AssistantClientActionBlockSchema,
    AssistantFollowupsBlockSchema,
]);
export type AssistantUiBlock = z.infer<typeof AssistantUiBlockSchema>;
export type AssistantGuideBlock = z.infer<typeof AssistantGuideBlockSchema>;
export type AssistantReleasesBlock = z.infer<typeof AssistantReleasesBlockSchema>;
export type AssistantCardsBlock = z.infer<typeof AssistantCardsBlockSchema>;
export type AssistantPendingActionBlock = z.infer<typeof AssistantPendingActionBlockSchema>;
export type AssistantChangeBlock = z.infer<typeof AssistantChangeBlockSchema>;
export type AssistantClientActionBlock = z.infer<typeof AssistantClientActionBlockSchema>;

/** Answer of `POST /api/assistant/actions/{id}/confirm`. */
export const AssistantActionOutcomeSchema = z.object({
    ok: z.boolean(),
    code: z.string(),
    message: z.string(),
    effect: z.object({ type: z.literal('navigate'), href: z.string() }).optional(),
});
export type AssistantActionOutcome = z.infer<typeof AssistantActionOutcomeSchema>;

// ---------------------------------------------------------------------------
// Homepage chips
// ---------------------------------------------------------------------------

export const HOME_CHIP_FIXED_KEYS = [
    'tv_tonight',
    'surprise_me',
    'request_something',
    'what_to_watch',
] as const;
export type HomeChipFixedKey = (typeof HOME_CHIP_FIXED_KEYS)[number];

export const HOME_CHIP_HISTORY_TEMPLATES = [
    'continue',
    'similar',
    'new_this_week',
    'list_new',
] as const;
export type HomeChipHistoryTemplate = (typeof HOME_CHIP_HISTORY_TEMPLATES)[number];

/**
 * A chip the server already answered: the text it shows, a one-line answer and
 * the blocks to show with it, all built from the user's own data in the
 * request locale. Clicking it shows the answer without a model call. The
 * server validates `ui` against {@link AssistantUiBlockSchema} before it
 * builds the chip.
 */
export const HomeResolvedChipSchema = z.object({
    kind: z.literal('resolved'),
    text: z.string().min(1).max(120),
    answer: z.string().min(1).max(300),
    ui: z.array(AssistantUiBlockSchema).max(3),
    /**
     * Set on a "continue" chip for a series the user is not done with: the
     * client may word it playfully ("How about a bit of X? · S3E4"). The click
     * still shows `answer` and `ui`.
     */
    proposal: z.object({ title: z.string().max(60), episode: z.string().max(20) }).optional(),
});
export type HomeResolvedChip = z.infer<typeof HomeResolvedChipSchema>;

/**
 * A suggestion under the homepage box. Fixed and history chips carry a key
 * the client renders in the user's language; AI chips carry free text and
 * resolved chips carry their finished text and answer.
 */
export type HomeChip =
    | { kind: 'fixed'; key: HomeChipFixedKey }
    | { kind: 'history'; template: HomeChipHistoryTemplate; title?: string }
    | { kind: 'ai'; text: string }
    | HomeResolvedChip;

/**
 * A poster tile on the modal's first screen. `movie` is a card the server
 * already built through the access-scoped queries (the same shape the answered
 * chips carry): the poster comes from its ids, a click plays or opens it with
 * the handlers a card in an answer uses. `continue`: the next episode of a
 * series in progress; `new`: a lately watched series with a new episode; `pick`:
 * an unwatched title of the library; `list`: a title of the curated list the
 * second row shows (library title, or a requestable one: `actionType: 'request'`).
 */
export const HOME_TILE_KINDS = ['continue', 'new', 'pick', 'list'] as const;
export type HomeTileKind = (typeof HOME_TILE_KINDS)[number];
export interface HomeTile {
    kind: HomeTileKind;
    movie: RecommendedMovie;
    /** The list a `list` tile comes from; set only in the mixed row, where the line names it. */
    source?: string;
}

/** The second poster row: one curated list of the day, with the name its heading shows. */
/** One pill's row, as the on-demand endpoint answers it (see `HomeListRow`). */
export const HomeListRowResponseSchema = z.object({
    id: z.string(),
    name: z.string(),
    tiles: z
        .array(
            z.object({
                kind: z.enum(HOME_TILE_KINDS),
                movie: RecommendedMovieSchema,
                source: z.string().optional(),
            }),
        )
        .max(10),
});

export interface HomeListChoice {
    /** A group id, or `mixed` for the blend of several services. */
    id: string;
    name: string;
}

export interface HomeListRow {
    /**
     * The day's pick, the pill that is selected when the box opens: a group of
     * lists (see the server's curated-list-groups) or `mixed`.
     */
    id: string;
    /** Without emoji; the heading and the "What's new in …?" chip say it. */
    name: string;
    tiles: HomeTile[];
    /**
     * The pills, in display order (the blend first). Absent in entries cached
     * before the switcher existed, and then there is no switcher.
     */
    choices?: HomeListChoice[];
}

export interface HomeAssistantData {
    /**
     * `full` (absent counts as full): the box asks the assistant. `search`: the
     * AI cannot be used for this user right now (feature off, provider not
     * answering, age-restricted profile); the box is the library search only and
     * never calls the assistant. A search-only object carries no chips, tiles,
     * list row or persona.
     */
    mode?: 'full' | 'search';
    chatbotName: string;
    chips: HomeChip[];
    /** Poster tiles for the modal's empty state; absent or fewer than two: no row. */
    tiles?: HomeTile[];
    /** Second row of the modal's empty state: today's curated list; absent or under two tiles: none. */
    listRow?: HomeListRow | null;
    /** Earlier turns a follow-up sends (the operator's context size); absent: 6. */
    historyTurns?: number;
    /**
     * Present: the box may greet and word chips by the user's own clock. `seed`
     * is stable per user, so the choice of wording is stable per user and day.
     */
    persona?: { seed: number };
}

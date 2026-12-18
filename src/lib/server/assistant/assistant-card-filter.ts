// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Which cards go under an answer: exactly the titles its text links, in text
 * order. The tools surface many rows per turn and the model names a few; cards
 * for titles the text never mentions (or for the very title the user asked
 * "something like") read as unrelated.
 *
 * @module server/assistant/assistant-card-filter
 */

import type { AssistantUiBlock } from '$lib/schemas/assistant-ui.js';
import type { RecommendedMovie } from '$lib/schemas/assistant-types.js';

const REF_LINK_RE = /\]\(ref:([^)\s]+)\)/g;

/** The refs an answer links, in text order, without repeats. */
export function refsInText(text: string): string[] {
    const refs: string[] = [];
    for (const match of text.matchAll(REF_LINK_RE)) {
        if (!refs.includes(match[1])) refs.push(match[1]);
    }
    return refs;
}

/** Movie and series cards kept under an answer that names none of them. */
const UNNAMED_TITLE_CARDS_MAX = 3;

const REF_LINK_WITH_TEXT_RE = /\[([^\]\n]*)\]\(ref:([^)\s]+)\)/g;
/** Titles shorter than this are too likely to be ordinary words to find in prose. */
const TITLE_MENTION_MIN_CHARS = 4;
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every place the text names `title` in plain words (case as written, whole words). */
function titleSpans(text: string, title: string): [number, number][] {
    const words = title.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (words.join('').length < TITLE_MENTION_MIN_CHARS) return [];
    const re = new RegExp(
        `(?<![\\p{L}\\p{N}])${words.map(escapeRegExp).join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`,
        'gu',
    );
    return [...text.matchAll(re)].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
}

/** An episode as the text can name it: by its code or by its own title. */
export interface NamedEpisode {
    season: number;
    episode: number;
    title?: string | null;
}

const SEASON_WORDS = 'staffel|season|saison|temporada|stagione|series';
const EPISODE_WORDS = 'folge|episode|ep\\.?|épisode|episodio|e';
/** "Episode 60": a placeholder name, no name of its own. */
const GENERIC_EPISODE_TITLE = /^(?:episode|folge|ep\.?)\s*\d+$/i;

/**
 * Where `text` names this episode, or -1: by its code ("S38E12", "S3E5",
 * "3x05", "Staffel 38, Folge 12", "Season 38 Episode 12") or by its title.
 * A series name alone names no episode.
 */
export function episodePosition(text: string, ep: NamedEpisode): number {
    const s = `0*${ep.season}`;
    const e = `0*${ep.episode}`;
    const edge = '(?<![\\p{L}\\p{N}])';
    const codes = [
        `${edge}s${s}\\s*[-. ]?\\s*e${e}(?![\\p{N}])`,
        `${edge}${s}x${e}(?![\\p{N}])`,
        `${edge}(?:${SEASON_WORDS})\\s*${s}\\s*[,.:;–-]?\\s*(?:(?:und|and|&)\\s*)?(?:${EPISODE_WORDS})\\s*${e}(?![\\p{N}])`,
    ];
    const at: number[] = [];
    for (const code of codes) {
        const found = new RegExp(code, 'iu').exec(text);
        if (found) at.push(found.index);
    }
    const title = ep.title?.trim() ?? '';
    if (title && !GENERIC_EPISODE_TITLE.test(title)) {
        const first = titleSpans(text, title)[0];
        if (first) at.push(first[0]);
    }
    return at.length > 0 ? Math.min(...at) : -1;
}

/**
 * True when the text puts a different episode code right after the episode's
 * series name ("Moonlit Harbour S04E10"): the card is for another episode
 * than the one the text means, however it came to be chosen. Several codes in
 * a row ("S06E03 und S06E04") all count as named. A card linked by one of
 * `linkedRefs` is judged by the mention it is linked on only: the series
 * named again further on with another code is an upcoming episode. An
 * unlinked card is fine when any mention of the series carries its code.
 */
export function contradictedByText(
    text: string,
    ep: NamedEpisode & { series: string },
    linkedRefs: readonly string[] = [],
): boolean {
    const first = /^\W{0,6}(?:s(\d{1,3})\s*e(\d{1,3})|(\d{1,2})x(\d{1,3}))(?![\p{N}])/iu;
    const more = /^\s*(?:,|und|and|&|\/|\+)\s*(?:s(\d{1,3})\s*)?e(\d{1,3})(?![\p{N}])/iu;
    const linkEnds: number[] = [];
    for (const m of text.matchAll(REF_LINK_WITH_TEXT_RE)) {
        if (linkedRefs.includes(m[2])) linkEnds.push((m.index ?? 0) + m[0].length);
    }
    let contradicted = false;
    for (const [, spanEnd] of titleSpans(text, ep.series)) {
        let rest = text.slice(spanEnd).replace(/^\]\(ref:[^)]*\)/, '');
        // The model linked THIS episode: only the mention it linked it on says
        // which episode it means; a later mention of the series ("bald: Ghosts
        // S06E05") is about another one.
        if (linkEnds.length > 0 && !linkEnds.some((end) => end >= spanEnd && end - spanEnd <= 80)) {
            continue;
        }
        let m = first.exec(rest);
        if (!m) continue;
        let season = Number(m[1] ?? m[3]);
        const codes: [number, number][] = [[season, Number(m[2] ?? m[4])]];
        rest = rest.slice(m[0].length);
        for (let next = more.exec(rest); next; next = more.exec(rest)) {
            season = next[1] ? Number(next[1]) : season;
            codes.push([season, Number(next[2])]);
            rest = rest.slice(next[0].length);
        }
        if (codes.some(([se, ee]) => se === ep.season && ee === ep.episode)) return false;
        contradicted = true;
    }
    return contradicted;
}

/**
 * The items an answer names, in text order: by a `[Title](ref:...)` link, or,
 * when the model wrote the title without a link (**Title**), by the title
 * itself. A link whose text is `subject` (the title the user asked
 * "something like") picks nothing: models put the wrong ref on it.
 *
 * An EPISODE item (`episode` given) is named by its ref link or by its code or
 * own title; its series' name alone does not name it, or an older sibling of
 * the episode the text means would be shown.
 */
export function mentionedInTextOrder<T>(
    text: string,
    items: readonly T[],
    describe: (item: T) => {
        refs: readonly string[];
        title: string | readonly string[];
        episode?: NamedEpisode & { series: string };
        /** True when the user has not watched this item (a same-named item is then not the subject). */
        unseen?: boolean;
    },
    subject: string | null = null,
): T[] {
    const described = items.map((item) => ({ item, ...describe(item) }));
    // A link under the subject's name picks nothing, unless its ref belongs to
    // an item the user has not seen: that is a different title with the same
    // name ("Star Trek" 1966 for "something like Star Trek"), recommended on purpose.
    const unseenRefs = new Set(described.flatMap((d) => (d.unseen ? d.refs : [])));
    const refPosition = new Map<string, number>();
    for (const match of text.matchAll(REF_LINK_WITH_TEXT_RE)) {
        if (isSubject(match[1], subject) && !unseenRefs.has(match[2])) continue;
        if (!refPosition.has(match[2])) refPosition.set(match[2], match.index ?? 0);
    }
    const found: { item: T; at: number }[] = [];
    const series = new Set(
        described.flatMap((d) => (d.episode ? [normalize(d.episode.series)] : [])),
    );
    // A linked item wins: its title is taken, so another item with the same
    // title (other year or country) is not shown for the same written name.
    const claimed = new Set<string>();
    const linked = new Set<T>();
    for (const { item, refs, title, episode } of described) {
        const at = refs.flatMap((ref) => refPosition.get(ref) ?? []);
        if (at.length === 0) continue;
        linked.add(item);
        found.push({ item, at: Math.min(...at) });
        if (!episode) for (const name of [title].flat()) claimed.add(normalize(name));
    }
    // Where each title is written, so a short title that only occurs inside a
    // longer one another item has ("Fullmetal Alchemist" in "Fullmetal
    // Alchemist: Brotherhood") is not counted as written itself.
    const spans = new Map<T, [number, number][]>();
    for (const { item, title, episode } of described) {
        if (episode) continue;
        spans.set(
            item,
            [title].flat().flatMap((name) => titleSpans(text, name)),
        );
    }
    const coveredByLonger = (item: T, span: [number, number]): boolean => {
        for (const [other, list] of spans) {
            if (other === item) continue;
            const inside = list.some(
                ([a, b]) => a <= span[0] && b >= span[1] && b - a > span[1] - span[0],
            );
            if (inside) return true;
        }
        return false;
    };
    // Then titles written without a link: one item per written title.
    for (const { item, title, episode } of described) {
        if (linked.has(item)) continue;
        if (episode) {
            const at = episodePosition(text, episode);
            // A code alone ("S04E12") needs its series named, unless only one series is on offer.
            const seriesNamed = series.size === 1 || titleSpans(text, episode.series).length > 0;
            const byTitle = episode.title ? titleSpans(text, episode.title).length > 0 : false;
            if (at >= 0 && (seriesNamed || byTitle)) found.push({ item, at });
            continue;
        }
        const names = [title].flat();
        if (names.some((name) => claimed.has(normalize(name)))) continue;
        const at = (spans.get(item) ?? []).filter((span) => !coveredByLonger(item, span));
        if (at.length === 0) continue;
        found.push({ item, at: Math.min(...at.map((span) => span[0])) });
        for (const name of names) claimed.add(normalize(name));
    }
    return found.sort((a, b) => a.at - b.at).map((entry) => entry.item);
}

/**
 * Every ref a card can be linked by (`<ext id>:<type>`, `episode:<id>`). An
 * episode card carries its series' provider ids, so it is linked by its
 * episode ref only: a series ref must pick the series card, not the episode.
 */
function cardRefs(card: RecommendedMovie): string[] {
    const ids = (card.externalIds ?? {}) as Record<string, string | null | undefined>;
    const watch = /^\/watch\/([^/]+)$/.exec(card.actionUrl ?? '');
    if (watch && watch[1] !== ids.internal) return [`episode:${decodeURIComponent(watch[1])}`];
    const refs: string[] = [];
    const type = card.mediaType === 'series' ? 'series' : 'movie';
    for (const [provider, value] of Object.entries(ids)) {
        if (provider !== 'internal' && value) refs.push(`${value}:${type}`);
    }
    return refs;
}

/**
 * A stable identity for a card: internal id + media type + the episode it
 * plays (episode cards share their series' internal id). Two different card
 * objects for the same title have the same key.
 */
export function cardKey(card: RecommendedMovie): string {
    const ids = (card.externalIds ?? {}) as Record<string, string | undefined>;
    const episodeOf = card.actionUrl?.startsWith('/watch/') ? card.actionUrl : '';
    return `${ids.internal ?? JSON.stringify(ids)}:${card.mediaType}:${episodeOf}`;
}

const normalize = (value: string): string =>
    value
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

/** True when `title` is the title the user asked "something like" about (the subject may run on into the sentence). */
export function isSubject(title: string, subject: string | null): boolean {
    const name = normalize(title);
    return Boolean(subject && name && (name === subject || subject.startsWith(`${name} `)));
}

/** "something like X" / "etwas wie X" / "similar to X": the X, or null. */
export function likeSubject(message: string): string | null {
    const match =
        /(?:something|anything|shows?|series|movies?|films?|titles?|etwas|was|serien?|filme?)?\s*(?:like|similar to|wie|ähnlich(?:e[rsn]?)? (?:wie|zu))\s+(.+?)\s*[?.!]*$/iu.exec(
            message.trim(),
        );
    const subject = match?.[1] ? normalize(match[1]) : '';
    return subject.length >= 2 ? subject : null;
}

/**
 * The title a "like X" request names, as written ("Ein Anime wie Hunter x
 * Hunter, den ich noch nicht kenne" -> "Hunter x Hunter"), or null. The title
 * must start with a capital or a digit, so "wie viele Folgen" and "like
 * something funny" name nothing. A relative clause or filter after it is cut.
 */
export function likeTitle(message: string): string | null {
    const match =
        /(?<![\p{L}])(?:so wie|wie|like|similar to|ähnlich(?:e[rsmn]?)? (?:wie|zu)|in der art von|more like)\s+((?:the |der |die |das )?[\p{Lu}\p{N}][^,;?!.\n]*)/u.exec(
            message,
        );
    if (!match || match.index === 0) return null;
    const cut = match[1].split(
        /\s+(?=(?:den|die|das|der|dem|aber|but|which|that|who|and|und|mit|with|ohne|without|nur|only|from|aus|bei|for|für|ich|i|that's|das)\s)/u,
    )[0];
    const title = cut.trim();
    return title.length >= 2 ? title : null;
}

/** A per-request hint that sends "like X" requests to similar_to, or null. */
export function similarToHint(message: string): string | null {
    const title = likeTitle(message);
    return title
        ? `The user asks for titles like "${title}": call similar_to with that title first, not search_media. Filter its result to what they asked for.`
        : null;
}

/**
 * `cards` reduced to the titles `text` names (linked, or written out), in text
 * order. With none named, up to three movie or series cards stay (tool order),
 * except the title the user asked "something like" about.
 */
export function filterCardsByText(
    cards: RecommendedMovie[],
    text: string,
    userMessage = '',
    /** Further cards a linked title may be taken from (the surfaced rows). */
    pool: RecommendedMovie[] = [],
    options: {
        /**
         * With none named: keep or drop episode cards. The surfaced rows of a
         * calendar answer ("new episodes") hold episodes of series the text never
         * mentions; cards the model chose itself (`show_cards`, a tool's UI
         * block) stay.
         */
        unnamedEpisodes?: 'keep' | 'drop';
        /**
         * Internal ids of the surfaced titles the user has not watched. A card
         * under the subject's name that the text LINKS and that is in this set
         * is another title with the same name, not the one the user named.
         */
        unseenIds?: ReadonlySet<string>;
    } = {},
): RecommendedMovie[] {
    const subject = likeSubject(userMessage);
    const linked = new Set(refsInText(text));
    const isUnseen = (card: RecommendedMovie): boolean => {
        const ids = (card.externalIds ?? {}) as Record<string, string | undefined>;
        return Boolean(ids['internal'] && options.unseenIds?.has(ids['internal']));
    };
    const withoutSubject = (list: RecommendedMovie[]): RecommendedMovie[] =>
        list.filter(
            (card) =>
                !isSubject(card.title, subject) ||
                (isUnseen(card) && cardRefs(card).some((ref) => linked.has(ref))),
        );

    const pool_ = [...cards, ...pool];
    const unique = pool_.filter(
        (card, index) => pool_.findIndex((other) => cardKey(other) === cardKey(card)) === index,
    );
    const picked = mentionedInTextOrder(
        text,
        unique,
        (card) => ({
            refs: cardRefs(card),
            title: card.title,
            unseen: isUnseen(card),
            ...(card.episode
                ? {
                      episode: {
                          series: card.episode.seriesTitle,
                          season: card.episode.seasonNumber,
                          episode: card.episode.episodeNumber,
                          title: card.episode.title,
                      },
                  }
                : {}),
        }),
        subject,
    );
    // The subject is dropped AFTER picking: its own name in the text ("Silo itself
    // is watched") picks it, and a pick list that holds only the subject must
    // fall through to "none named", not to "no cards".
    const wrongEpisode = (card: RecommendedMovie): boolean =>
        card.episode !== undefined &&
        contradictedByText(
            text,
            {
                series: card.episode.seriesTitle,
                season: card.episode.seasonNumber,
                episode: card.episode.episodeNumber,
            },
            cardRefs(card),
        );
    const named = withoutSubject(picked).filter((card) => !wrongEpisode(card));
    if (named.length > 0) return named;
    // The text names none of the cards ("the three I've shown"): the cards the
    // tools surfaced still go under it, but a wall of them does not. Movies and
    // series are capped at three, in tool order; an episode card stays only
    // where the caller keeps unnamed episodes, as before.
    let titles = 0;
    return withoutSubject(cards).filter((card) => {
        if (card.episode) {
            return !wrongEpisode(card) && options.unnamedEpisodes !== 'drop';
        }
        return titles++ < UNNAMED_TITLE_CARDS_MAX;
    });
}

/**
 * `blocks` with its card groups replaced by one group of `cards` (the first
 * group's title and layout); no group at all when `cards` is empty. Other
 * blocks keep their place.
 */
export function withFilteredCards(
    blocks: AssistantUiBlock[],
    cards: RecommendedMovie[],
): AssistantUiBlock[] {
    let placed = false;
    const out: AssistantUiBlock[] = [];
    for (const block of blocks) {
        if (block.type !== 'cards') {
            out.push(block);
        } else if (!placed && cards.length > 0) {
            placed = true;
            out.push({ ...block, items: cards.slice(0, 50) });
        }
    }
    return out;
}

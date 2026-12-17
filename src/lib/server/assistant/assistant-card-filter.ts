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
 * `cards` reduced to the titles `text` links, in text order. With no ref in
 * the text (or none that matches a card) the cards stay as they are, except
 * the title the user asked "something like" about.
 */
export function filterCardsByText(
    cards: RecommendedMovie[],
    text: string,
    userMessage = '',
    /** Further cards a linked title may be taken from (the surfaced rows). */
    pool: RecommendedMovie[] = [],
): RecommendedMovie[] {
    const subject = likeSubject(userMessage);
    const withoutSubject = (list: RecommendedMovie[]): RecommendedMovie[] =>
        subject ? list.filter((card) => normalize(card.title) !== subject) : list;

    const picked: RecommendedMovie[] = [];
    const seen = new Set<string>();
    for (const ref of refsInText(text)) {
        for (const card of [...cards, ...pool]) {
            if (!cardRefs(card).includes(ref)) continue;
            const key = cardKey(card);
            if (seen.has(key)) continue;
            seen.add(key);
            picked.push(card);
        }
    }
    return picked.length > 0 ? withoutSubject(picked) : withoutSubject(cards);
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

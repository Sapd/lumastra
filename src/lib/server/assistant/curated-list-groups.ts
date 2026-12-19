// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Groups of curated lists, derived from the list definitions alone.
 *
 * Lists whose ids share a stem and differ only by a type suffix
 * (`<stem>-movies`, `<stem>-shows`, `<stem>-all`) form one group; a list
 * without such a suffix is a group of its own. The group is what the homepage
 * box rotates through and what the assistant names ("what's new in <label>?").
 * Nothing here knows a list by name: the only literals are the generic type
 * suffixes.
 *
 * Pure: no database, no config. Unit-tested with invented lists.
 *
 * @module server/assistant/curated-list-groups
 */

export interface CuratedListDef {
    list_id: string;
    name: string;
}

export type CuratedListKind = 'movies' | 'shows' | 'all' | 'single';

export interface CuratedGroupList {
    id: string;
    name: string;
    kind: CuratedListKind;
}

export interface CuratedGroup {
    /** The shared stem, or the list id of an ungrouped list. */
    id: string;
    /** What a person calls it: no emoji, no trailing type word (for a group of two or more). */
    label: string;
    lists: CuratedGroupList[];
}

const SUFFIX = /^(.+)-(movies|shows|all)$/;
const TYPE_WORD = /\s+(movies|shows|all)$/i;
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}]|\uFE0F|\u200D|\u20E3/gu;

/** The name without emoji and surrounding space. */
export function stripEmoji(name: string): string {
    return name.replace(EMOJI, '').replace(/\s+/g, ' ').trim();
}

/** The name without emoji and without a trailing "Movies" / "Shows" / "All". */
export function stripTypeWord(name: string): string {
    return stripEmoji(name).replace(TYPE_WORD, '').trim();
}

/** Lower case, no emoji, single spaces: how a name is compared. */
export function foldListName(name: string): string {
    return stripEmoji(name).toLowerCase();
}

/** The leading words all names share (compared ignoring case), in the first name's spelling. */
function commonLeadingWords(names: readonly string[]): string {
    const split = names.map((name) => name.split(' ').filter(Boolean));
    const first = split[0] ?? [];
    let count = 0;
    while (
        count < first.length &&
        split.every((words) => words[count]?.toLowerCase() === first[count].toLowerCase())
    ) {
        count++;
    }
    return first.slice(0, count).join(' ');
}

function groupLabel(id: string, lists: readonly CuratedGroupList[]): string {
    if (lists.length === 1) return stripEmoji(lists[0].name) || id;
    const stripped = lists.map((list) => stripTypeWord(list.name));
    const common = commonLeadingWords(stripped);
    if (common) return common;
    return stripped.find(Boolean) ?? (stripEmoji(lists[0].name) || id);
}

/**
 * The groups of `defs`, in the order their first list appears. A suffix makes a
 * stem only when at least two lists share that stem; a lone `<x>-movies` is a
 * group of its own with its full list id. Every list of a group is read (see
 * {@link groupSourceListIds}). Group ids are
 * unique.
 */
export function groupCuratedLists(defs: readonly CuratedListDef[]): CuratedGroup[] {
    const stemMembers = new Map<string, Set<string>>();
    for (const def of defs) {
        const match = SUFFIX.exec(def.list_id);
        if (!match) continue;
        const members = stemMembers.get(match[1]) ?? new Set<string>();
        members.add(def.list_id);
        stemMembers.set(match[1], members);
    }
    const order: string[] = [];
    const byKey = new Map<string, { id: string; lists: CuratedGroupList[] }>();
    for (const def of defs) {
        const match = SUFFIX.exec(def.list_id);
        const stem = match && (stemMembers.get(match[1])?.size ?? 0) >= 2 ? match : null;
        const key = stem ? `stem:${stem[1]}` : `list:${def.list_id}`;
        const entry = byKey.get(key) ?? { id: stem ? stem[1] : def.list_id, lists: [] };
        if (!byKey.has(key)) {
            byKey.set(key, entry);
            order.push(key);
        }
        const kind: CuratedListKind = stem ? (stem[2] as CuratedListKind) : 'single';
        if (!entry.lists.some((list) => list.id === def.list_id)) {
            entry.lists.push({ id: def.list_id, name: def.name, kind });
        }
    }
    const used = new Set<string>();
    return order.flatMap((key) => {
        const entry = byKey.get(key);
        if (!entry) return [];
        // A stem that equals the id of an ungrouped list would share its id.
        let id = entry.id;
        while (used.has(id)) id = `${id}-group`;
        used.add(id);
        return [{ id, lists: entry.lists, label: groupLabel(id, entry.lists) }];
    });
}

/**
 * The lists a group's titles come from: all of them. An `-all` id says nothing
 * reliable about what a list holds (one was renamed to a shows-only list and
 * kept its id), so none is read alone; the cards are deduplicated and
 * interleaved by their own media type.
 */
export function groupSourceListIds(group: CuratedGroup): string[] {
    return group.lists.map((list) => list.id);
}

/** The group a model or a person means: by group id, label, list id or list name. */
export function findCuratedGroup(
    groups: readonly CuratedGroup[],
    query: string,
): CuratedGroup | null {
    const wanted = foldListName(query);
    if (!wanted) return null;
    const rank = (group: CuratedGroup): number => {
        if (group.id.toLowerCase() === wanted) return 0;
        if (foldListName(group.label) === wanted) return 0;
        if (group.lists.some((list) => list.id.toLowerCase() === wanted)) return 1;
        if (group.lists.some((list) => foldListName(list.name) === wanted)) return 1;
        return 2;
    };
    let best: CuratedGroup | null = null;
    let bestRank = 2;
    for (const group of groups) {
        const r = rank(group);
        if (r < bestRank) {
            best = group;
            bestRank = r;
        }
    }
    return best;
}

/** Alternates `a` and `b`, starting with `a`; the longer one's rest follows. */
export function interleave<T>(a: readonly T[], b: readonly T[]): T[] {
    const out: T[] = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (i < a.length) out.push(a[i]);
        if (i < b.length) out.push(b[i]);
    }
    return out;
}

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Prefetch for progress questions ("where was I in X", "wo war ich bei X",
 * "what's next in X"). The tool is certain, so it can run before the first
 * model round and the model only has to write the answer.
 *
 * Two steps, both conservative: a whole-message pattern that yields a title
 * candidate, and a title lookup (the same `searchMediaByTitle` and access
 * boundary `series_progress` uses) that must find exactly one series. Anything
 * else returns null and the model picks its tools as before.
 *
 * @module server/assistant/progress-prefetch
 */

import type postgres from 'postgres';
import { searchMediaByTitle } from '../database/queries/assistant-rag.queries.js';
import type { MediaAccessBoundary } from '../database/queries/builders/media-access-boundary.js';

// The whole message must be the question: a title-shaped tail after the cue.
// The cue is followed by `in|bei|of|von|with|mit|…` and then the title.
const PROGRESS_PATTERNS: readonly RegExp[] = [
    // en
    /^where (?:was|am|did) i(?: (?:leave off|stop|get to|up to))? (?:in|with|on|at) (.+)$/,
    /^where (?:was|am) i (?:in|with|on|at) (.+)$/,
    /^where did i (?:leave off|stop) (?:in|with|on) (.+)$/,
    /^what(?:'s| is) (?:next|up next) (?:in|on|for|of) (.+)$/,
    /^what(?:'s| is) the next (?:episode|ep) (?:of|in|for) (.+)$/,
    /^which episode (?:is|comes) next (?:of|in|for) (.+)$/,
    /^(?:continue|resume) (?:watching )?(.+)$/,
    // de
    /^wo war ich (?:bei|in|mit) (.+)$/,
    /^wo bin ich (?:bei|in|mit) (.+)$/,
    /^wo (?:habe|hab) ich (?:bei|in|mit) (.+?) aufgeh[öo]rt$/,
    /^wie geht(?:'s| es) (?:weiter|nun weiter) (?:bei|in|mit) (.+)$/,
    /^was kommt (?:als n[äa]chstes|danach|jetzt) (?:bei|in|von) (.+)$/,
    /^(?:welche|was ist die) n[äa]chste (?:folge|episode) (?:von|bei|in) (.+)$/,
    /^n[äa]chste (?:folge|episode) (?:von|bei|in) (.+)$/,
    /^(?:mach|mache) (?:bei|mit) (.+) weiter$/,
    /^(?:weiter ?schauen|weiterschauen) (?:bei|mit|von) (.+)$/,
];

/** Not a title: a pronoun, a time or a generic object of "what's next". */
const NOT_A_TITLE =
    /^(?:it|that|this|them|one|es|das|dem|dort|there|here|to watch|to see|on tv|on tonight|(?:the )?tv(?: tonight| today)?|tonight|today|tomorrow|heute|abend|heute abend|morgen|for me|for us|fuer mich|für mich|for dinner|im tv|im fernsehen|auf tv|on netflix|zum schauen|zum anschauen|der liste|my list|my watchlist|meiner liste|meiner watchlist|the list|watching|schauen)$/;

const MAX_TITLE_CHARS = 60;

function normalise(text: string): string {
    return text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

/**
 * The series title a progress question asks about, or null when the message is
 * not clearly one. Pure; no lookup.
 */
export function detectProgressQuestionTitle(message: string): string | null {
    const text = message
        .trim()
        .toLowerCase()
        .replace(/[\s!.?…]+$/u, '')
        .replace(/\s+/g, ' ');
    if (text.length === 0 || text.length > 120) return null;
    for (const pattern of PROGRESS_PATTERNS) {
        const match = pattern.exec(text);
        if (!match) continue;
        let title = match[1].trim();
        // Quoted title: strip the quotes.
        title = title.replace(/^["'„“‚‘«»]+|["'“”‘’»«]+$/gu, '').trim();
        // A second clause or a list is a different question.
        if (/[,;:]|\b(?:and|und|oder|or|but|aber)\b/.test(title) && !/^".+"$/.test(match[1])) {
            return null;
        }
        title = title.replace(/^(?:the series|die serie|der serie|the show|die show)\s+/, '');
        if (title.length < 2 || title.length > MAX_TITLE_CHARS) return null;
        if (NOT_A_TITLE.test(title)) return null;
        return title;
    }
    return null;
}

/**
 * The one accessible series a progress question names, or null. "Unambiguous"
 * means exactly one series matches, or exactly one of several has a title equal
 * to the asked one.
 */
export async function resolveProgressPrefetchSeries(
    sql: postgres.Sql,
    message: string,
    access: MediaAccessBoundary,
): Promise<{ seriesId: string; title: string } | null> {
    const asked = detectProgressQuestionTitle(message);
    if (!asked) return null;
    const rows = (
        await searchMediaByTitle(sql, { title: asked, mediaTypes: ['tv'], limit: 5, access })
    ).filter((row) => row.media_type === 'tv' && row.media_id);
    if (rows.length === 0) return null;
    const wanted = normalise(asked);
    const exact = rows.filter((row) =>
        [row.title, row.original_title, row.english_title].some(
            (name) => typeof name === 'string' && normalise(name) === wanted,
        ),
    );
    const pick = rows.length === 1 ? rows[0] : exact.length === 1 ? exact[0] : null;
    if (!pick?.media_id) return null;
    return { seriesId: pick.media_id, title: pick.title };
}

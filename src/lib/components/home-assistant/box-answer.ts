// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Rendering of the homepage box's answers, the same while they stream and when
 * they are done, so the finished answer replaces the streamed one without a
 * visible change:
 *
 * - a title reference that is still arriving (`[The Ha`, `[The Hands](ref:11`)
 *   shows as plain title text, never as markdown syntax, and becomes a link the
 *   moment its closing `)` arrives;
 * - the text is rendered per paragraph, so finished paragraphs keep their DOM
 *   (and their links stay clickable) while the last one grows.
 */
import { linkifyTitlesOnce, parseMarkdownLinks } from '$lib/utils/assistant-utils';
import { sanitizeAssistantHtml } from '$lib/components/ai-assistant/assistant-sanitize';

/** A complete markdown link at the start of the string. */
const COMPLETE_LINK = /^\[[^\]\n]+\]\([^)\n]+\)/;

/**
 * Hide the markdown of a link that has not finished arriving: the open `[`,
 * a closed `]` still waiting for its `(…)`, or a target cut off mid-way. Only
 * the title text stays. A trailing unmatched `**` is dropped the same way.
 */
export function settleStreamingMarkdown(text: string): string {
    let result = text;
    const open = result.lastIndexOf('[');
    if (open >= 0 && !COMPLETE_LINK.test(result.slice(open))) {
        const tail = result.slice(open + 1);
        // Titles sit on one line; a `[` followed by a line break is plain text.
        if (!tail.includes('\n')) {
            const close = tail.indexOf(']');
            if (close < 0) {
                result = result.slice(0, open) + tail;
            } else {
                const after = tail.slice(close + 1);
                // `[x] and more`: a closed bracket not followed by `(` is text.
                if (after === '' || after.startsWith('(')) {
                    result = result.slice(0, open) + tail.slice(0, close);
                }
            }
        }
    }
    const boldMarks = result.match(/\*\*/g)?.length ?? 0;
    if (boldMarks % 2 === 1) {
        const last = result.lastIndexOf('**');
        result = result.slice(0, last) + result.slice(last + 2);
    }
    return result;
}

/**
 * Split an answer into paragraphs (blank lines). A code fence can span blank
 * lines, so text with one stays whole.
 */
export function splitParagraphs(text: string): string[] {
    if (text.includes('```')) return [text];
    return text
        .split(/\n{2,}/)
        .map((part) => part.replace(/^\n+|\n+$/g, ''))
        .filter((part) => part.length > 0);
}

/**
 * The answer as sanitized HTML, one string per paragraph. Titles of the shown
 * cards that the model named without a reference are linked at their first
 * mention across the whole answer, as in the full chat.
 */
export function renderAnswerParagraphs(
    text: string,
    movies: ReadonlyArray<{ title: string }>,
    streaming: boolean,
): string[] {
    const source = streaming ? settleStreamingMarkdown(text) : text;
    const linked = new Set<number>();
    return splitParagraphs(source).map((paragraph) => {
        const once = linkifyTitlesOnce(parseMarkdownLinks(paragraph), movies, linked);
        for (const index of once.linked) linked.add(index);
        return sanitizeAssistantHtml(once.html);
    });
}

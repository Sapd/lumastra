// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import { sanitizeAssistantHtml } from '$lib/components/ai-assistant/assistant-sanitize';
vi.mock('$lib/components/ai-assistant/assistant-sanitize', async (importOriginal) => {
    const actual =
        await importOriginal<typeof import('$lib/components/ai-assistant/assistant-sanitize')>();
    return { ...actual, sanitizeAssistantHtml: vi.fn(actual.sanitizeAssistantHtml) };
});

import {
    plainAnswerText,
    renderAnswerParagraphs,
    settleStreamingMarkdown,
    splitParagraphs,
} from './box-answer';

describe('settleStreamingMarkdown', () => {
    it('shows a title that is still arriving as plain text', () => {
        expect(settleStreamingMarkdown('Heute passt [Harbour Ni')).toBe('Heute passt Harbour Ni');
        expect(settleStreamingMarkdown('Heute passt [Harbour Night]')).toBe(
            'Heute passt Harbour Night',
        );
        expect(settleStreamingMarkdown('Heute passt [Harbour Night](ref:11')).toBe(
            'Heute passt Harbour Night',
        );
    });

    it('keeps a finished link and plain brackets as they are', () => {
        const done = 'Heute passt [Harbour Night](ref:11:movie) gut';
        expect(settleStreamingMarkdown(done)).toBe(done);
        expect(settleStreamingMarkdown('Option [a] und mehr')).toBe('Option [a] und mehr');
        expect(settleStreamingMarkdown('Liste [\nweiter')).toBe('Liste [\nweiter');
    });

    it('drops a bold marker that has not closed yet', () => {
        expect(settleStreamingMarkdown('Das ist **wich')).toBe('Das ist wich');
        expect(settleStreamingMarkdown('Das ist **wichtig**')).toBe('Das ist **wichtig**');
    });
});

describe('splitParagraphs', () => {
    it('splits on blank lines and keeps code fences whole', () => {
        expect(splitParagraphs('Eins\n\nZwei\nnoch zwei\n\n\nDrei')).toEqual([
            'Eins',
            'Zwei\nnoch zwei',
            'Drei',
        ]);
        expect(splitParagraphs('```\na\n\nb\n```')).toEqual(['```\na\n\nb\n```']);
    });
});

describe('renderAnswerParagraphs', () => {
    const movies = [{ title: 'Harbour Night' }, { title: 'Quiet Pines' }];

    it('turns a title into a link as soon as its reference is complete', () => {
        const partial = renderAnswerParagraphs('Heute passt [Harbour Night](ref:11', movies, true);
        expect(partial[0]).not.toContain('ref:');
        expect(partial[0]).not.toContain('[');
        const complete = renderAnswerParagraphs(
            'Heute passt [Harbour Night](ref:11:movie)',
            [],
            true,
        );
        expect(complete[0]).toContain('data-ref="11:movie"');
        expect(complete[0]).toContain('>Harbour Night</a>');
    });

    it('renders finished paragraphs the same while streaming and when done', () => {
        const done = 'Erst [Harbour Night](ref:11:movie).\n\nDann Quiet Pines und mehr.';
        const streamed = renderAnswerParagraphs(done.slice(0, done.length - 8), movies, true);
        const final = renderAnswerParagraphs(done, movies, false);
        expect(streamed[0]).toBe(final[0]);
    });

    it('links a title named without a reference once, at its first mention', () => {
        // Each paragraph starts with a word: happy-dom drops a tag at the very
        // start of a fragment (plain DOMPurify there too; browsers keep it).
        const html = renderAnswerParagraphs(
            'Erst Quiet Pines.\n\nAuch Quiet Pines.',
            movies,
            false,
        );
        expect(html[0]).toContain('data-movie-index="1"');
        expect(html[1]).not.toContain('data-movie-index');
    });
});

describe('renderAnswerParagraphs: finished paragraphs are not sanitized again', () => {
    const movies = [{ title: 'Harbour Night' }, { title: 'Quiet Pines' }];
    const sanitize = vi.mocked(sanitizeAssistantHtml);

    it('re-sanitizes only the growing paragraph while streaming', () => {
        const first = 'Cache probe one: Quiet Pines is calm.';
        const second = 'Cache probe two, still growing';
        renderAnswerParagraphs(`${first}\n\n${second}`, movies, true);
        sanitize.mockClear();
        const again = renderAnswerParagraphs(`${first}\n\n${second} and growing`, movies, true);
        expect(sanitize).toHaveBeenCalledTimes(1);
        expect(again[1]).toContain('and growing');
    });

    it('gives the same HTML as an uncached render, links included', () => {
        const text = 'Cache probe three Quiet Pines.\n\nCache probe four Quiet Pines again.';
        const cold = renderAnswerParagraphs(text, movies, false);
        const warm = renderAnswerParagraphs(text, movies, false);
        expect(warm).toEqual(cold);
        // The title is linked once, at its first mention, also when served from the cache.
        expect(warm[0]).toContain('data-movie-index="1"');
        expect(warm[1]).not.toContain('data-movie-index');
    });

    it('does not serve a paragraph for other cards or another link history', () => {
        const paragraph = 'Cache probe five Quiet Pines.';
        const withCards = renderAnswerParagraphs(paragraph, movies, false);
        const withoutCards = renderAnswerParagraphs(paragraph, [], false);
        expect(withCards[0]).toContain('data-movie-index="1"');
        expect(withoutCards[0]).not.toContain('data-movie-index');
        // After an earlier paragraph linked the title, this one must not link it.
        const after = renderAnswerParagraphs(
            `Cache probe six Quiet Pines.\n\n${paragraph}`,
            movies,
            false,
        );
        expect(after[1]).not.toContain('data-movie-index');
    });
});

describe('plainAnswerText', () => {
    it('reads link titles without their targets', () => {
        expect(
            plainAnswerText('Try [Harbour Lights](ref:12:movie) and **[Quillon](ref:9:tv)**.'),
        ).toBe('Try Harbour Lights and Quillon.');
    });
});

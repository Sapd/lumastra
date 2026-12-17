// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { renderAnswerParagraphs, settleStreamingMarkdown, splitParagraphs } from './box-answer';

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

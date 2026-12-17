// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach } from 'vitest';

const searchMediaByTitle = vi.fn();
vi.mock('../database/queries/assistant-rag.queries.js', () => ({ searchMediaByTitle }));

const { detectProgressQuestionTitle, resolveProgressPrefetchSeries } =
    await import('./progress-prefetch.js');

describe('detectProgressQuestionTitle', () => {
    it.each([
        ['Where was I in Breaking Bad?', 'breaking bad'],
        ['where did I leave off in The Expanse', 'the expanse'],
        ["What's next in Severance?", 'severance'],
        ['what is the next episode of Dark', 'dark'],
        ['continue Andor', 'andor'],
        ['Wo war ich bei Dark?', 'dark'],
        ['wo war ich in Babylon Berlin', 'babylon berlin'],
        ['Wie geht es weiter bei Tatort?', 'tatort'],
        ['Was kommt als nächstes bei Stranger Things', 'stranger things'],
        ['nächste Folge von Dark', 'dark'],
        ['Mach bei Succession weiter', 'succession'],
        ['where was I in "Fenwick"', 'fenwick'],
    ])('%s -> %s', (message, title) => {
        expect(detectProgressQuestionTitle(message)).toBe(title);
    });

    it.each([
        'Hi',
        "what's next to watch?",
        "what's next on TV tonight",
        'where was I in it',
        'Wo war ich heute abend?',
        'wo war ich bei Dark und was kommt danach',
        'recommend something like Dark',
        'continue',
        'continue watching',
        'what is the best series',
        'Wie geht es weiter bei der Liste',
        "where was I in Dark, and what's new in the library",
    ])('rejects %s', (message) => {
        expect(detectProgressQuestionTitle(message)).toBeNull();
    });
});

describe('resolveProgressPrefetchSeries', () => {
    const sql = {} as never;
    const access = {} as never;
    const row = (id: string, title: string) => ({ media_id: id, title, media_type: 'tv' });
    beforeEach(() => searchMediaByTitle.mockReset());

    it('returns the one matching series', async () => {
        searchMediaByTitle.mockResolvedValue([row('a', 'Dark')]);
        expect(await resolveProgressPrefetchSeries(sql, 'Wo war ich bei Dark?', access)).toEqual({
            seriesId: 'a',
            title: 'Dark',
        });
        expect(searchMediaByTitle).toHaveBeenCalledWith(
            sql,
            expect.objectContaining({ title: 'dark', mediaTypes: ['tv'], access }),
        );
    });

    it('takes the exact title among several partial matches', async () => {
        searchMediaByTitle.mockResolvedValue([
            row('a', 'Star Trek'),
            row('b', 'Star Trek: Picard'),
        ]);
        const out = await resolveProgressPrefetchSeries(sql, 'where was I in Star Trek', access);
        expect(out?.seriesId).toBe('a');
    });

    it('is null when the title is ambiguous, unknown, or the message is no progress question', async () => {
        searchMediaByTitle.mockResolvedValue([row('a', 'Dark Matter'), row('b', 'Dark Angel')]);
        expect(await resolveProgressPrefetchSeries(sql, 'where was I in Dark', access)).toBeNull();
        searchMediaByTitle.mockResolvedValue([]);
        expect(await resolveProgressPrefetchSeries(sql, 'where was I in Dark', access)).toBeNull();
        searchMediaByTitle.mockClear();
        expect(await resolveProgressPrefetchSeries(sql, 'recommend a thriller', access)).toBeNull();
        expect(searchMediaByTitle).not.toHaveBeenCalled();
    });
});

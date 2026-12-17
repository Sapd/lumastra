// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach } from 'vitest';

const searchMediaByTitle = vi.fn();
vi.mock('../database/queries/assistant-rag.queries.js', () => ({ searchMediaByTitle }));

const { detectProgressQuestionTitle, resolveProgressPrefetchSeries } =
    await import('./progress-prefetch.js');

describe('detectProgressQuestionTitle', () => {
    it.each([
        ['Where was I in Harbor Lights?', 'harbor lights'],
        ['where did I leave off in The Salt Road', 'the salt road'],
        ["What's next in Ironwood?", 'ironwood'],
        ['what is the next episode of Dark', 'dark'],
        ['continue Orrin', 'orrin'],
        ['Wo war ich bei Dark?', 'dark'],
        ['wo war ich in Quill Harbor', 'quill harbor'],
        ['Wie geht es weiter bei Rivermark?', 'rivermark'],
        ['Was kommt als nächstes bei Moth Lane', 'moth lane'],
        ['nächste Folge von Dark', 'dark'],
        ['Mach bei Marlowe Keep weiter', 'marlowe keep'],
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
            row('a', 'Star Quay'),
            row('b', 'Star Quay: Beacon'),
        ]);
        const out = await resolveProgressPrefetchSeries(sql, 'where was I in Star Quay', access);
        expect(out?.seriesId).toBe('a');
    });

    it('is null when the one row is only a longer title that contains the asked one', async () => {
        searchMediaByTitle.mockResolvedValue([row('a', 'Lost in Space')]);
        expect(await resolveProgressPrefetchSeries(sql, 'where was I in Lost', access)).toBeNull();
    });

    it('takes a contained title only for a long enough query', async () => {
        searchMediaByTitle.mockResolvedValue([row('a', 'The Harbor Lights Chronicles')]);
        expect(
            (await resolveProgressPrefetchSeries(sql, 'where was I in Harbor Lights', access))
                ?.seriesId,
        ).toBe('a');
    });

    it('ignores a leading article on either side', async () => {
        searchMediaByTitle.mockResolvedValue([row('a', 'The Salt Road')]);
        expect(
            (await resolveProgressPrefetchSeries(sql, 'where was I in Salt Road', access))
                ?.seriesId,
        ).toBe('a');
    });

    it('is null when the title is ambiguous, unknown, or the message is no progress question', async () => {
        searchMediaByTitle.mockResolvedValue([row('a', 'Glass Matter'), row('b', 'Glass Angel')]);
        expect(await resolveProgressPrefetchSeries(sql, 'where was I in Dark', access)).toBeNull();
        searchMediaByTitle.mockResolvedValue([]);
        expect(await resolveProgressPrefetchSeries(sql, 'where was I in Dark', access)).toBeNull();
        searchMediaByTitle.mockClear();
        expect(await resolveProgressPrefetchSeries(sql, 'recommend a thriller', access)).toBeNull();
        expect(searchMediaByTitle).not.toHaveBeenCalled();
    });
});

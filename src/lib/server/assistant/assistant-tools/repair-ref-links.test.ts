// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { repairRefLinks } from './dispatch.js';

const EP = 'episode:4a0291f6-9388-4ad4-9b6b-607f2c183759';
const surfaced = new Map<string, unknown>([
    ['1215:series', {}],
    [EP, {}],
]);

describe('repairRefLinks', () => {
    it('keeps a ref a tool returned', () => {
        expect(repairRefLinks('See [Californication](ref:1215:series).', surfaced)).toBe(
            'See [Californication](ref:1215:series).',
        );
    });

    it('adds the missing ref: prefix to a known ref', () => {
        expect(
            repairRefLinks('[Californication](1215:series) and [Outside](' + EP + ')', surfaced),
        ).toBe('[Californication](ref:1215:series) and [Outside](ref:' + EP + ')');
    });

    it('turns empty, invented and unknown refs into plain titles', () => {
        expect(
            repairRefLinks(
                '[Die Braut](ref:) [Solo](ref:tv:12107) [Supergirl](ref:c6e639d4_supergirl_2026) [The Great](ref) [Reacher](108978:series)',
                surfaced,
            ),
        ).toBe('Die Braut Solo Supergirl The Great Reacher');
    });

    it('leaves ordinary links alone', () => {
        const text = 'Docs: [Lumastra](https://lumastra.org) and [here](/watch/abc).';
        expect(repairRefLinks(text, surfaced)).toBe(text);
    });

    it('turns a title written as a ref into plain text (ref:Solo Leveling)', () => {
        expect(
            repairRefLinks('Top: [Solo Leveling](ref:Solo Leveling) and [42](ref:42).', new Map()),
        ).toBe('Top: Solo Leveling and 42.');
    });

    it('leaves an ordinary link with a space in its target alone', () => {
        const text = 'See [the docs](https://example.org/a b).';
        expect(repairRefLinks(text, new Map())).toBe(text);
    });

    it('turns a link to a provider scheme or a bare id into its plain title', () => {
        expect(
            repairRefLinks(
                '[The Simpsons](jellyfin:83a2c67a8c1a402fb20e5d8f6b47b114) [Dusk Atlas](tmdb:4242) [Quiet Silo](imdb:tt1234567) [Glass Meadow](tvdb:777) [Tin Orchard](83a2c67a8c1a402fb20e5d8f6b47b114) [Mail](mailto:someone@example.org)',
                new Map(),
            ),
        ).toBe('The Simpsons Dusk Atlas Quiet Silo Glass Meadow Tin Orchard Mail');
    });

    it('turns a link with a target that is neither a URL nor a path into its title', () => {
        expect(
            repairRefLinks('See [the docs](example.org/docs) and [x](//evil.example).', new Map()),
        ).toBe('See the docs and x.');
    });

    it('keeps the links the client renders: http(s) and same-origin paths', () => {
        const text =
            'See [Lumastra](https://lumastra.org/guides), [Jellyfin](https://media.example.org/web/index.html#!/details?id=83a2c67a8c1a402fb20e5d8f6b47b114) and [Watch](/watch/abc?x=1).';
        expect(repairRefLinks(text, new Map())).toBe(text);
    });
});

describe('repairRefLinks: links whose ref belongs to another title', () => {
    const rows = new Map<string, unknown>([
        ['501:series', { title: 'Moonlit Harbour' }],
        ['502:series', { title: 'The Tin Orchard Returns', english_title: 'Tin Orchard' }],
        ['503:series', { title: 'Paper Lanterns: Second Light' }],
        ['504:movie', { title: 'Paper Lanterns' }],
    ]);

    it('re-points a link whose text names another result', () => {
        expect(repairRefLinks('Try [Tin Orchard](ref:501:series).', rows)).toBe(
            'Try [Tin Orchard](ref:502:series).',
        );
    });

    it('unlinks a link whose text matches no result', () => {
        expect(repairRefLinks('Try [Glass Meadow](ref:501:series).', rows)).toBe(
            'Try Glass Meadow.',
        );
    });

    it('keeps a link whose text names its row, in part or in full', () => {
        expect(repairRefLinks('[Moonlit Harbour: Part 2](ref:501:series)', rows)).toBe(
            '[Moonlit Harbour: Part 2](ref:501:series)',
        );
        expect(repairRefLinks('[Tin Orchard](ref:502:series)', rows)).toBe(
            '[Tin Orchard](ref:502:series)',
        );
    });

    it('turns tv:N:series and movie:N:movie into proper refs when the item exists', () => {
        expect(
            repairRefLinks(
                '[Moonlit Harbour](tv:501:series) [Paper Lanterns](movie:504:movie)',
                rows,
            ),
        ).toBe('[Moonlit Harbour](ref:501:series) [Paper Lanterns](ref:504:movie)');
        expect(repairRefLinks('[Moonlit Harbour](ref:tv:501)', rows)).toBe(
            '[Moonlit Harbour](ref:501:series)',
        );
    });

    it('turns an odd form without a matching item into plain text', () => {
        expect(repairRefLinks('[Glass Meadow](tv:999:series)', rows)).toBe('Glass Meadow');
    });

    describe('episode refs', () => {
        const EP2 = 'episode:5b1392a7-1111-4ad4-9b6b-607f2c183759';
        const episodes = new Map<string, unknown>([
            ['700:series', { title: 'Sand Kingdom' }],
            [
                EP,
                {
                    title: 'Moonlit Harbour',
                    episode: { seasonNumber: 2, episodeNumber: 5, title: 'Lost at Sea' },
                },
            ],
            [
                EP2,
                {
                    title: 'Sand Kingdom',
                    episode: { seasonNumber: 1, episodeNumber: 3, title: 'Dune Walk' },
                },
            ],
        ]);

        it('keeps a link that names the series, the episode title or the code', () => {
            for (const text of ['Moonlit Harbour', 'Lost at Sea', 'Staffel 2, Folge 5', 'S2E5']) {
                expect(repairRefLinks(`[${text}](ref:${EP})`, episodes)).toBe(
                    `[${text}](ref:${EP})`,
                );
            }
        });

        it("re-points a link that names another series' episode to the series", () => {
            expect(repairRefLinks(`[Sand Kingdom](ref:${EP})`, episodes)).toBe(
                '[Sand Kingdom](ref:700:series)',
            );
        });

        it('re-points to the episode the link text names by title or code', () => {
            expect(repairRefLinks(`[Dune Walk](ref:${EP})`, episodes)).toBe(
                `[Dune Walk](ref:${EP2})`,
            );
            expect(repairRefLinks(`[S1E3](ref:${EP})`, episodes)).toBe(`[S1E3](ref:${EP2})`);
        });

        it('unlinks a link that fits no result', () => {
            expect(repairRefLinks(`[Tulsa Reign](ref:${EP})`, episodes)).toBe('Tulsa Reign');
        });

        describe('code or title after the link names another episode', () => {
            const EP3 = 'episode:6c2493b8-2222-4ad4-9b6b-607f2c183759';
            const base = new Map<string, unknown>([
                [
                    EP,
                    {
                        title: 'Moonlit Harbour',
                        episode: { seasonNumber: 2, episodeNumber: 5, title: 'Lost at Sea' },
                    },
                ],
            ]);
            const withSibling = new Map(base).set(EP3, {
                title: 'Moonlit Harbour',
                episode: { seasonNumber: 2, episodeNumber: 6, title: 'Salt Wind' },
            });

            it('keeps the ref when the code and title match', () => {
                const t = `[Moonlit Harbour](ref:${EP}) S02E05 "Lost at Sea" airs today`;
                expect(repairRefLinks(t, base)).toBe(t);
            });

            it('re-points to the surfaced episode the code names', () => {
                expect(
                    repairRefLinks(
                        `[Moonlit Harbour](ref:${EP}) S02E06 "Salt Wind" airs`,
                        withSibling,
                    ),
                ).toBe(`[Moonlit Harbour](ref:${EP3}) S02E06 "Salt Wind" airs`);
            });

            it('re-points by the quoted title alone', () => {
                expect(
                    repairRefLinks(`[Moonlit Harbour](ref:${EP}): "Salt Wind" airs`, withSibling),
                ).toBe(`[Moonlit Harbour](ref:${EP3}): "Salt Wind" airs`);
            });

            it('falls back to the series ref when the named episode is not surfaced', () => {
                const rows = new Map(base).set('700:series', { title: 'Moonlit Harbour' });
                expect(
                    repairRefLinks(`[Moonlit Harbour](ref:${EP}) S02E09 "Exit Row" airs`, rows),
                ).toBe('[Moonlit Harbour](ref:700:series) S02E09 "Exit Row" airs');
            });

            it('unlinks when neither the episode nor the series is surfaced', () => {
                expect(
                    repairRefLinks(`[Moonlit Harbour](ref:${EP}) S02E09 "Exit Row" airs`, base),
                ).toBe('Moonlit Harbour S02E09 "Exit Row" airs');
            });

            it('reads a code inside the link text', () => {
                expect(repairRefLinks(`[Moonlit Harbour S02E09](ref:${EP})`, base)).toBe(
                    'Moonlit Harbour S02E09',
                );
            });

            it('ignores a code that is further on in the sentence', () => {
                const t = `[Moonlit Harbour](ref:${EP}) is back, and Other Show S02E09 too`;
                expect(repairRefLinks(t, base)).toBe(t);
            });
        });
    });
});

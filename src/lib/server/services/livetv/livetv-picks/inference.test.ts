// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
    dismissalKey,
    inferInterests,
    inferSlotHabits,
    markFixtureRepeats,
    matchGuide,
    parseFixture,
    parseProgramme,
    sameTeam,
    selectForNow,
    teamTokens,
    type GuideCandidate,
    type WatchedProgramme,
} from './inference.js';

const TZ = 'Europe/Berlin';

function view(
    title: string,
    startIso: string,
    minutes = 90,
    description: string | null = null,
): WatchedProgramme {
    const start = new Date(startIso);
    return {
        title,
        description,
        genres: null,
        programmeStart: start,
        programmeEnd: new Date(start.getTime() + 120 * 60_000),
        watchedSeconds: minutes * 60,
    };
}

function candidate(
    title: string,
    startIso: string,
    channelIds: string[] = ['ch-1'],
    extra: Partial<GuideCandidate> = {},
): GuideCandidate {
    const start = new Date(startIso);
    return {
        title,
        description: null,
        genres: null,
        start,
        end: new Date(start.getTime() + 120 * 60_000),
        channelIds,
        repeat: false,
        ...extra,
    };
}

describe('parseFixture / parseProgramme', () => {
    it('reads a league label, two sides and cuts the matchday suffix', () => {
        const p = parseProgramme(
            'Live BL: FC Nordhafen - Sportfreunde Altbach, Topspiel, 14. Spieltag',
            null,
            null,
        );
        expect(p.competition).toBe('Bundesliga');
        expect(p.fixtures).toEqual([{ home: 'FC Nordhafen', away: 'Sportfreunde Altbach' }]);
    });

    it('tells the second division from the first', () => {
        expect(parseProgramme('Live 2. BL: Kranstadt - Moorbach', null, null).competition).toBe(
            '2. Bundesliga',
        );
    });

    it('reads "@" pairings and drops a league abbreviation in front', () => {
        expect(parseFixture('Live NFL Harbor Gulls @ Ridge Hawks')).toEqual({
            home: 'Harbor Gulls',
            away: 'Ridge Hawks',
        });
    });

    it('takes the matches of a conference from its description', () => {
        const p = parseProgramme(
            'Live 2. BL: Sonntags-Konferenz, 16. Spieltag',
            'Der 16. Spieltag mit Kranstadt 04 - 1. FC Moorbach, SV Eichenfeld - Lindau United und Talheim - Burgwald. Moderation: Jemand.',
            null,
        );
        expect(p.fixtures).toHaveLength(3);
        expect(p.fixtures[0]).toEqual({ home: 'Kranstadt 04', away: '1. FC Moorbach' });
    });

    it('does not read fixtures out of a magazine description or a talk show title', () => {
        expect(
            parseProgramme('BL Kompakt: 14. Spieltag', 'Mit FC Nordhafen - Altbach und mehr.', null)
                .fixtures,
        ).toEqual([]);
        expect(
            parseProgramme('Live BL: Fan Talk - Die Fußballdebatte', null, null).fixtures,
        ).toEqual([]);
        expect(parseProgramme('Krimiabend - Folge 5', null, null).sport).toBe(false);
    });
});

describe('teams', () => {
    it('matches a short and a long name of one club but not two clubs sharing a word', () => {
        expect(sameTeam(teamTokens('Nordhafen'), teamTokens('FC Nordhafen 1908'))).toBe(true);
        expect(sameTeam(teamTokens('Eintracht Altbach'), teamTokens('Eintracht Moorbach'))).toBe(
            false,
        );
    });
});

describe('inferInterests', () => {
    it('follows the club that appears on two days, not its one-off opponents', () => {
        const interests = inferInterests(
            [
                view('Live BL: FC Nordhafen - Altbach', '2026-11-28T14:30:00Z'),
                view('Live BL: Moorbach - Nordhafen', '2026-12-05T14:30:00Z'),
            ],
            [],
            TZ,
        );
        expect(interests.clubs.map((c) => c.name)).toEqual(['FC Nordhafen']);
        expect(interests.competitions).toEqual([{ name: 'Bundesliga', days: 2 }]);
    });

    it('ignores programmes left on only briefly (zapping)', () => {
        const interests = inferInterests(
            [
                view('Live BL: FC Nordhafen - Altbach', '2026-11-28T14:30:00Z', 2),
                view('Live BL: Moorbach - Nordhafen', '2026-12-05T14:30:00Z', 3),
            ],
            [],
            TZ,
        );
        expect(interests.clubs).toEqual([]);
    });

    it('follows a show watched on two days, with the hour it is watched', () => {
        const interests = inferInterests(
            [
                view('Abendjournal', '2026-12-16T19:00:00Z', 15),
                view('Abendjournal', '2026-12-17T19:00:00Z', 15),
                view('Einmal Gesehen', '2026-12-17T20:00:00Z', 60),
                view('Sendepause', '2026-12-17T03:00:00Z', 60),
            ],
            [],
            TZ,
        );
        expect(interests.shows).toEqual([
            { titleKey: 'abendjournal', title: 'Abendjournal', days: 2, hours: [20] },
        ]);
    });
});

describe('review regressions', () => {
    it('does not follow every club of a conference, only its league', () => {
        const konferenz = (iso: string) =>
            view(
                'Live 2. BL: Sonntags-Konferenz',
                iso,
                90,
                'Der Spieltag mit Kranstadt - Moorbach, Lindau - Talheim und Eichenfeld - Burgwald.',
            );
        const interests = inferInterests(
            [konferenz('2026-11-29T12:00:00Z'), konferenz('2026-12-06T12:00:00Z')],
            [],
            TZ,
        );
        expect(interests.clubs).toEqual([]);
        expect(interests.competitions).toEqual([{ name: '2. Bundesliga', days: 2 }]);
    });

    it('counts a match and its replay the next day once', () => {
        const interests = inferInterests(
            [
                view('Live BL: FC Nordhafen - Altbach', '2026-12-05T14:30:00Z'),
                view('BL: Nordhafen - Altbach', '2026-12-06T09:00:00Z'),
            ],
            [],
            TZ,
        );
        expect(interests.clubs).toEqual([]);
        expect(interests.competitions).toEqual([]);
    });

    it("keeps reserve and women's teams apart from the first team", () => {
        expect(sameTeam(teamTokens('Nordhafen II'), teamTokens('FC Nordhafen'))).toBe(false);
        expect(sameTeam(teamTokens('Nordhafen Frauen'), teamTokens('Nordhafen'))).toBe(false);
        expect(sameTeam(teamTokens('Nordhafen II'), teamTokens('FC Nordhafen II'))).toBe(true);
        expect(sameTeam(teamTokens('Real Nordhafen'), teamTokens('Atletico Nordhafen'))).toBe(
            false,
        );
    });

    it('does not read a sport and an event name as two teams', () => {
        expect(parseProgramme('Tennis - Invented Masters Finals', null, null).fixtures).toEqual([]);
        expect(parseProgramme('Whiskey - Eine Reise', null, null).sport).toBe(false);
    });

    it('ignores a view whose programme has no length', () => {
        const zero = { ...view('Abendjournal', '2026-12-16T19:00:00Z', 30) };
        zero.programmeEnd = zero.programmeStart;
        expect(inferInterests([zero, zero], [], TZ).shows).toEqual([]);
    });
});

describe('inferSlotHabits', () => {
    it('finds a channel tuned on the same weekday and hour on two dates', () => {
        const slots = inferSlotHabits(
            [
                { channelId: 'sport-3', watchedAt: new Date('2026-11-27T17:41:00Z') },
                { channelId: 'sport-3', watchedAt: new Date('2026-11-27T17:42:00Z') },
                { channelId: 'sport-3', watchedAt: new Date('2026-12-11T17:19:00Z') },
                { channelId: 'news', watchedAt: new Date('2026-12-07T19:00:00Z') },
            ],
            TZ,
        );
        expect(slots).toEqual([{ channelId: 'sport-3', weekday: 5, hour: 18, days: 2 }]);
    });
});

describe('markFixtureRepeats', () => {
    it('marks later airings of a match under other titles, and morning airings without "Live"', () => {
        const marked = markFixtureRepeats(
            [
                candidate('Live BL: FC Nordhafen - Altbach', '2026-12-19T16:45:00Z'),
                candidate('BL: FC Nordhafen - Altbach', '2026-12-20T00:45:00Z'),
                candidate('Bundesliga: Moorbach - Kranstadt', '2026-12-21T09:50:00Z'),
                candidate('Live Bundesliga: Lindau - Talheim', '2026-12-20T14:30:00Z'),
            ],
            TZ,
        );
        expect(marked.map((c) => c.repeat)).toEqual([false, true, true, false]);
    });
});

describe('matchGuide', () => {
    const interests = inferInterests(
        [
            view('Live BL: FC Nordhafen - Altbach', '2026-11-28T14:30:00Z'),
            view('Live BL: Moorbach - Nordhafen', '2026-12-05T14:30:00Z'),
            view('Abendjournal', '2026-12-16T19:00:00Z', 15),
            view('Abendjournal', '2026-12-17T19:00:00Z', 15),
        ],
        [],
        TZ,
    );

    it('ranks the club match over a league match over a show', () => {
        const picks = matchGuide(
            interests,
            [
                candidate('Abendjournal', '2026-12-20T19:00:00Z'),
                candidate('Live BL: Kranstadt - Lindau', '2026-12-20T14:30:00Z'),
                candidate('Live BL: Nordhafen - Talheim', '2026-12-20T16:30:00Z'),
            ],
            TZ,
        );
        expect(picks.map((p) => p.reason)).toEqual(['club', 'competition', 'show']);
        expect(picks[0].fixture).toEqual({ home: 'Nordhafen', away: 'Talheim' });
    });

    it('skips repeats, filler and a show outside its usual hour', () => {
        const picks = matchGuide(
            interests,
            [
                candidate('Live BL: Nordhafen - Talheim', '2026-12-20T16:30:00Z', ['ch-1'], {
                    repeat: true,
                }),
                candidate('Sendepause', '2026-12-20T16:30:00Z'),
                candidate('Abendjournal', '2026-12-20T03:00:00Z'),
            ],
            TZ,
        );
        expect(picks).toEqual([]);
    });

    it('merges one match listed under two titles at the same time', () => {
        const picks = matchGuide(
            interests,
            [
                candidate('Live BL: Nordhafen - Talheim', '2026-12-20T16:30:00Z', ['ch-1']),
                candidate(
                    'Live BL: Nordhafen gegen Talheim, 15. Spieltag - Talheim - Nordhafen',
                    '2026-12-20T16:30:00Z',
                    ['ch-2'],
                ),
            ],
            TZ,
        );
        expect(picks).toHaveLength(1);
        expect(picks[0].channelIds).toEqual(['ch-1', 'ch-2']);
    });

    it('suggests what a habit channel shows at the habit hour, on that channel first', () => {
        const slotInterests = inferInterests(
            [],
            [
                { channelId: 'sport-3', watchedAt: new Date('2026-11-27T17:41:00Z') },
                { channelId: 'sport-3', watchedAt: new Date('2026-12-11T17:19:00Z') },
            ],
            TZ,
        );
        const picks = matchGuide(
            slotInterests,
            [
                candidate('Live 2. BL: Kranstadt - Moorbach', '2026-12-18T17:30:00Z', [
                    'other',
                    'sport-3',
                ]),
                candidate('Live 2. BL: Lindau - Talheim', '2026-12-19T17:30:00Z', ['sport-3']),
            ],
            TZ,
        );
        expect(picks.map((p) => p.title)).toEqual(['Live 2. BL: Kranstadt - Moorbach']);
        expect(picks[0].reason).toBe('slot');
        expect(picks[0].channelIds[0]).toBe('sport-3');
    });
});

describe('selectForNow', () => {
    const now = new Date('2026-12-20T15:00:00Z').getTime();
    const mk = (titleKey: string, startMin: number, durMin: number, score: number) => ({
        titleKey,
        start: new Date(now + startMin * 60_000),
        end: new Date(now + (startMin + durMin) * 60_000),
        score,
    });

    it('keeps live and starting-within-two-hours picks, best score first, live before upcoming', () => {
        const chosen = selectForNow(
            [
                mk('later', 180, 60, 500),
                mk('soon', 60, 90, 300),
                mk('live', -30, 90, 300),
                mk('ending', -80, 85, 400),
            ],
            now,
            new Set(),
        );
        expect(chosen.map((p) => p.titleKey)).toEqual(['live', 'soon']);
    });

    it('leaves out a dismissed airing', () => {
        const live = mk('live', -30, 90, 300);
        expect(selectForNow([live], now, new Set([dismissalKey('live', live.start)]))).toEqual([]);
    });
});

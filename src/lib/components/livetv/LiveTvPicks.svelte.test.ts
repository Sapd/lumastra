// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/** The home-page Live TV picks card. Invented clubs, channels and titles. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$env/dynamic/public', () => ({ env: {} }));
const dismissLiveTvPick = vi.fn();
const getLiveTvPicks = vi.fn();
vi.mock('$lib/api/livetv-picks.js', () => ({
    dismissLiveTvPick: (...args: unknown[]) => dismissLiveTvPick(...args),
    getLiveTvPicks: () => getLiveTvPicks(),
}));
const toastError = vi.fn();
vi.mock('$lib/stores/toast.store', () => ({
    toasts: { error: (...a: unknown[]) => toastError(...a) },
}));

import LiveTvPicks from './LiveTvPicks.svelte';
import type { LiveTvPick } from '$lib/schemas/livetv-picks.js';

const NOW = new Date('2026-12-20T15:00:00Z').getTime();
const MIN = 60_000;

function pick(startMin: number, extra: Partial<LiveTvPick> = {}): LiveTvPick {
    return {
        titleKey: 'live bl nordhafen talheim',
        title: 'Live BL: Nordhafen - Talheim, 15. Spieltag',
        description: 'Invented preview text.',
        start: new Date(NOW + startMin * MIN).toISOString(),
        end: new Date(NOW + (startMin + 120) * MIN).toISOString(),
        live: startMin <= 0,
        reason: 'club',
        reasonLabel: 'FC Nordhafen',
        competition: 'Bundesliga',
        home: 'Nordhafen',
        away: 'Talheim',
        channel: {
            id: '0b0e8a52-0000-4000-8000-000000000001',
            name: 'Sport Nord',
            logoHref: '/logo.png',
        },
        ...extra,
    };
}

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe('LiveTvPicks', () => {
    it('shows a live match with its minute, teams, reason and a watch link to the channel', () => {
        render(LiveTvPicks, { initialPicks: [pick(-34)], now: NOW, refresh: false });
        expect(screen.getByTestId('livetv-pick-title').textContent).toContain('Nordhafen');
        expect(screen.getByTestId('livetv-pick-title').textContent).toContain('Talheim');
        expect(screen.getByTestId('livetv-pick-time').textContent).toContain("34'");
        expect(screen.getByText(/FC Nordhafen/)).toBeTruthy();
        const link = screen.getByTestId('livetv-pick-watch') as HTMLAnchorElement;
        expect(link.getAttribute('href')).toContain('/watch/0b0e8a52-0000-4000-8000-000000000001');
        expect(link.textContent).toContain('Sport Nord');
    });

    it('shows when a coming programme starts and how long until then', () => {
        render(LiveTvPicks, {
            initialPicks: [
                pick(70, {
                    reason: 'show',
                    home: undefined,
                    away: undefined,
                    title: 'Abendjournal',
                }),
            ],
            now: NOW,
            refresh: false,
        });
        expect(screen.getByTestId('livetv-pick-title').textContent).toContain('Abendjournal');
        expect(screen.getByTestId('livetv-pick-time').textContent).toMatch(
            /1 h 10 min|1 Std\. 10 Min\./,
        );
    });

    it('shows a second pick smaller and nothing when the list is empty', () => {
        render(LiveTvPicks, {
            initialPicks: [
                pick(-10),
                pick(60, {
                    titleKey: 'abendjournal',
                    title: 'Abendjournal',
                    home: undefined,
                    away: undefined,
                }),
            ],
            now: NOW,
            refresh: false,
        });
        expect(screen.getByTestId('livetv-pick-main')).toBeTruthy();
        expect(screen.getByTestId('livetv-pick-secondary')).toBeTruthy();
        cleanup();
        render(LiveTvPicks, { initialPicks: [], now: NOW, refresh: false });
        expect(screen.queryByTestId('livetv-picks')).toBeNull();
    });

    it('hides a dismissed pick at once and stores the dismissal', async () => {
        dismissLiveTvPick.mockResolvedValue({ data: null, error: null });
        const p = pick(-10);
        render(LiveTvPicks, { initialPicks: [p], now: NOW, refresh: false });
        await fireEvent.click(screen.getByTestId('livetv-pick-dismiss'));
        expect(dismissLiveTvPick).toHaveBeenCalledWith(p.titleKey, p.start);
        expect(screen.queryByTestId('livetv-picks')).toBeNull();
    });

    it('brings the pick back with an error toast when the dismissal fails', async () => {
        dismissLiveTvPick.mockResolvedValue({ data: null, error: 'Server error' });
        render(LiveTvPicks, { initialPicks: [pick(-10)], now: NOW, refresh: false });
        await fireEvent.click(screen.getByTestId('livetv-pick-dismiss'));
        await vi.waitFor(() => expect(toastError).toHaveBeenCalled());
        expect(screen.getByTestId('livetv-pick-main')).toBeTruthy();
    });
});

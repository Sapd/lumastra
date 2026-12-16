// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

/** The TV guide card: channel, day and time, live badge and watch link. Invented titles. */
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$env/dynamic/public', () => ({ env: {} }));

import AssistantGuideCard from './AssistantGuideCard.svelte';

const NOW = new Date('2026-12-16T12:00:00').getTime();
const HOUR = 3600_000;
const item = (startOffset: number, extra: Record<string, unknown> = {}) => ({
    title: 'Topliga: Bayern - Dortmund',
    start: new Date(NOW + startOffset).toISOString(),
    end: new Date(NOW + startOffset + 2 * HOUR).toISOString(),
    live: false,
    channels: [{ id: 'chan-1', name: 'Orb Sport' }],
    ...extra,
});

afterEach(cleanup);

describe('AssistantGuideCard', () => {
    it('shows channel, title and time, without a badge or link when it starts later', () => {
        render(AssistantGuideCard, { item: item(30 * HOUR), now: NOW });
        expect(screen.getByTestId('assistant-guide-channel').textContent).toBe('Orb Sport');
        expect(screen.getByText('Topliga: Bayern - Dortmund')).toBeTruthy();
        expect(screen.getByTestId('assistant-guide-when').textContent).toMatch(/\d{2}:\d{2}/);
        expect(screen.queryByTestId('assistant-guide-live')).toBeNull();
        expect(screen.queryByTestId('assistant-guide-watch')).toBeNull();
    });

    it('shows the live badge and a watch link while it is on', () => {
        render(AssistantGuideCard, { item: item(-HOUR), now: NOW });
        expect(screen.getByTestId('assistant-guide-live')).toBeTruthy();
        const link = screen.getByTestId('assistant-guide-watch') as HTMLAnchorElement;
        expect(link.getAttribute('href')).toContain('/watch/chan-1');
    });

    it('marks a probable repeat with a badge', () => {
        render(AssistantGuideCard, { item: item(30 * HOUR, { repeat: true }), now: NOW });
        expect(screen.getByTestId('assistant-guide-repeat')).toBeTruthy();
    });

    it('shows no repeat badge by default', () => {
        render(AssistantGuideCard, { item: item(30 * HOUR), now: NOW });
        expect(screen.queryByTestId('assistant-guide-repeat')).toBeNull();
    });

    it('renders hostile titles as text and keeps a hostile channel id in one path segment', () => {
        render(AssistantGuideCard, {
            item: item(-HOUR, {
                title: '<img src=x onerror=alert(1)>',
                channels: [{ id: '../../admin', name: '<b>x</b>' }],
            }),
            now: NOW,
        });
        expect(document.querySelector('img[src="x"]')).toBeNull();
        expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
        const href = screen.getByTestId('assistant-guide-watch').getAttribute('href') ?? '';
        expect(href).toContain('/watch/..%2F..%2Fadmin');
        expect(href.split('/watch/')[1]).not.toContain('/');
    });
});

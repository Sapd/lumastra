// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

/**
 * Seam test: the homepage's admin-configured hero toolbar (HERO_BUTTONS)
 * must resolve an icon NAME from the server-provided `data.navIcons` (see
 * resolve-nav-icons.ts / +layout.server.ts), not the client-side
 * navigationIconMap catalog import this task removed.
 */

import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readable } from 'svelte/store';
import { afterNavigate, replaceState } from '$app/navigation';

vi.mock('$app/environment', () => ({ browser: false }));
vi.mock('$app/stores', () => ({
    page: readable({ data: {}, url: new URL('http://localhost/') }),
    navigating: readable(null),
}));
vi.mock('$app/navigation', () => ({
    afterNavigate: vi.fn(),
    beforeNavigate: vi.fn(),
    goto: vi.fn(),
    invalidate: vi.fn(),
    invalidateAll: vi.fn(),
    preloadData: vi.fn(async () => undefined),
    replaceState: vi.fn(),
}));
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$lib/api/user', () => ({
    dismissOnboardingStep: vi.fn(async () => undefined),
}));

import HomePage from './+page.svelte';
import { env } from '$env/dynamic/public';
import * as m from '$lib/paraglide/messages';

const ICON_FIXTURE = {
    default: { a: { viewBox: '0 0 24 24' }, path: [{ d: 'M1 1 FIXTURE-PATH' }] },
};

function baseData(overrides: Record<string, unknown> = {}) {
    return {
        user: { username: 'denis' },
        features: {},
        homepage: {},
        hero: {},
        heroButtons: [],
        widgetOrder: [],
        widgetVisibility: {},
        pluginWidgets: [],
        navIcons: {},
        ...overrides,
    };
}

describe('homepage hero buttons: icon resolution from page data', () => {
    afterEach(() => {
        cleanup();
        delete env.PUBLIC_JELLYFINURL;
        delete env.PUBLIC_AUDIOBOOKURL;
        vi.restoreAllMocks();
    });

    test.each(['jellyfin.local', 'jellyfin.local:8096'])(
        'invalid public upstream URL %s does not crash the homepage',
        (base) => {
            env.PUBLIC_JELLYFINURL = base;
            env.PUBLIC_AUDIOBOOKURL = base;
            render(HomePage, {
                data: baseData({ features: { jellyfin: true, audiobooks: true } }),
            } as never);
            expect(screen.getByRole('link', { name: m.browse() })).toBeTruthy();
            expect(screen.queryByRole('link', { name: /Movies|Audiobooks/i })).toBeNull();
        },
    );

    test('keeps public base paths and queries on valid homepage links', () => {
        env.PUBLIC_JELLYFINURL = 'https://proxy/jellyfin/?tenant=one';
        env.PUBLIC_AUDIOBOOKURL = 'https://proxy/audiobookshelf/?tenant=one';
        render(HomePage, {
            data: baseData({ features: { jellyfin: true, audiobooks: true } }),
        } as never);
        const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
        expect(hrefs).toContain('https://proxy/jellyfin/web/?tenant=one#/home.html');
        expect(hrefs).toContain('https://proxy/audiobookshelf?tenant=one');
    });

    test('localizes the non-Mac modifier label', () => {
        expect(m.shortcut_ctrl_f({}, { locale: 'en' })).toBe('(Ctrl+F)');
        expect(m.shortcut_ctrl_f({}, { locale: 'de' })).toBe('(Strg+F)');
    });

    test.each(['MacIntel', 'Win32'])('shows the search shortcut for %s', async (platform) => {
        vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
        render(HomePage, { data: baseData() } as never);
        await waitFor(() => {
            expect(
                screen.getByText(platform === 'MacIntel' ? '(⌘F)' : m.shortcut_ctrl_f()),
            ).toBeTruthy();
        });
    });

    test('renders the server-resolved icon for a configured hero button', () => {
        render(HomePage, {
            data: baseData({
                heroButtons: [
                    {
                        id: 'b1',
                        action: 'link',
                        label: 'Docs',
                        icon: 'book-open',
                        enabled: true,
                        url: '/docs',
                    },
                ],
                navIcons: { 'book-open': ICON_FIXTURE },
            }),
        } as never);

        const path = document.querySelector('path[d="M1 1 FIXTURE-PATH"]');
        expect(path).toBeTruthy();
        expect(screen.getByText('Docs')).toBeTruthy();
    });

    test('renders no icon (not a crash) for a hero button whose name is unresolved', () => {
        render(HomePage, {
            data: baseData({
                heroButtons: [
                    {
                        id: 'b1',
                        action: 'link',
                        label: 'Docs',
                        icon: 'this-was-never-configured',
                        enabled: true,
                        url: '/docs',
                    },
                ],
                navIcons: {},
            }),
        } as never);

        expect(screen.getByText('Docs')).toBeTruthy();
        expect(document.querySelector('.hero-btn__icon')).toBeNull();
    });

    test('default toolbar offers "Set up a Jellyfin app" when /j is on', () => {
        render(HomePage, { data: baseData({ features: { jellyfinCompat: true } }) } as never);
        const link = screen.getByRole('link', { name: m.settings_connections_connect_client() });
        expect(link.getAttribute('href')).toContain('/settings/connections?connect=jellyfin');
        expect(link.getAttribute('target')).toBeNull();
    });

    test('default toolbar hides "Set up a Jellyfin app" when /j is off', () => {
        render(HomePage, { data: baseData({ features: { jellyfinCompat: false } }) } as never);
        expect(
            screen.queryByRole('link', { name: m.settings_connections_connect_client() }),
        ).toBeNull();
    });
});

describe('homepage: search and ask share one door', () => {
    afterEach(() => cleanup());

    const withBox = () =>
        baseData({
            homeAssistant: { chatbotName: 'Lumi', chips: [] },
        });

    test('the hero Search button opens the assistant modal, not the search overlay', async () => {
        render(HomePage, { data: withBox() } as never);
        await fireEvent.click(screen.getAllByRole('button', { name: m.search() })[0]);
        await waitFor(() => expect(screen.getByTestId('home-assistant-panel')).toBeTruthy());
    });

    test('the default hero has no separate Assistant button', () => {
        render(HomePage, {
            data: baseData({
                features: { aiAssistant: true },
                homeAssistant: { chatbotName: 'Lumi', chips: [] },
            }),
        } as never);
        expect(screen.queryByRole('button', { name: m.assistant_label() })).toBeNull();
        expect(screen.getAllByRole('button', { name: m.search() }).length).toBeGreaterThan(0);
    });

    test('an admin toolbar with an assistant entry renders no button for it', () => {
        render(HomePage, {
            data: baseData({
                homeAssistant: { chatbotName: 'Lumi', chips: [] },
                heroButtons: [
                    { id: 'a', action: 'assistant', label: 'Assistant', icon: 'x', enabled: true },
                    { id: 's', action: 'search', label: 'Search', icon: 'x', enabled: true },
                ],
            }),
        } as never);
        expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy();
    });

    test('?q= opens the modal with the text as the draft and sends nothing', async () => {
        render(HomePage, { data: withBox() } as never);
        const navigated = vi.mocked(afterNavigate).mock.calls.map((call) => call[0]);
        for (const callback of navigated) {
            callback({ to: { url: new URL('http://localhost/?q=dune') }, type: 'enter' } as never);
        }
        const panel = await screen.findByTestId('home-assistant-panel');
        await waitFor(() =>
            expect((panel.querySelector('textarea') as HTMLTextAreaElement).value).toBe('dune'),
        );
        expect(replaceState).toHaveBeenCalled();
    });

    test('?q= opens the search-only box too, with the text as the draft', async () => {
        render(HomePage, {
            data: baseData({ homeAssistant: { mode: 'search', chatbotName: '', chips: [] } }),
        } as never);
        const navigated = vi.mocked(afterNavigate).mock.calls.map((call) => call[0]);
        for (const callback of navigated) {
            callback({ to: { url: new URL('http://localhost/?q=dune') }, type: 'enter' } as never);
        }
        const panel = await screen.findByTestId('home-assistant-panel');
        await waitFor(() =>
            expect((panel.querySelector('textarea') as HTMLTextAreaElement).value).toBe('dune'),
        );
    });
});

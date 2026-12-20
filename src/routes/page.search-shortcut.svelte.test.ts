// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

/**
 * ⌘F / Ctrl+F and the hero's Search button on the homepage open the assistant
 * box in search mode (the cursor in its input). The box is always there for a
 * signed-in user, search only where the assistant cannot be used; the old overlay
 * is not on the homepage.
 */

import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readable } from 'svelte/store';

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
    getSearchPreference: vi.fn(async () => ({ data: { fulltextSearch: false } })),
    updateSearchPreference: vi.fn(async () => ({ data: { fulltextSearch: false } })),
}));
vi.mock('$lib/api/content', () => ({
    search: vi.fn(async () => ({ data: { items: [] }, error: null })),
    getAvailableCategories: vi.fn(async () => ({ data: null, error: 'off' })),
}));

import HomePage from './+page.svelte';
import * as m from '$lib/paraglide/messages';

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

const withBox = () =>
    baseData({
        homeAssistant: { chatbotName: 'Lumi', chips: [{ kind: 'fixed', key: 'surprise_me' }] },
    });

describe('homepage search shortcut', () => {
    afterEach(cleanup);

    test.each([
        ['Ctrl+F', { ctrlKey: true }],
        ['⌘F', { metaKey: true }],
    ])('%s opens the box in search mode with the cursor in the input', async (_name, modifier) => {
        render(HomePage, { data: withBox() } as never);
        await fireEvent.keyDown(window, { key: 'f', ...modifier });
        const panel = await screen.findByTestId('home-assistant-panel');
        const input = panel.querySelector('textarea');
        await waitFor(() => expect(document.activeElement).toBe(input));
        // The old overlay is not mounted next to the box.
        expect(screen.queryByRole('dialog', { name: m.common_search() })).toBeNull();
    });

    test('the hero Search button opens the same box', async () => {
        render(HomePage, { data: withBox() } as never);
        await fireEvent.click(screen.getByRole('button', { name: m.search() }));
        const panel = await screen.findByTestId('home-assistant-panel');
        await waitFor(() => expect(document.activeElement).toBe(panel.querySelector('textarea')));
    });

    test('where the assistant is off the same shortcut opens the search-only box', async () => {
        render(HomePage, {
            data: baseData({
                homeAssistant: { mode: 'search', chatbotName: '', chips: [] },
            }),
        } as never);
        await fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
        const panel = await screen.findByTestId('home-assistant-panel');
        await waitFor(() => expect(document.activeElement).toBe(panel.querySelector('textarea')));
        expect(panel.getAttribute('aria-label')).toBe(m.home_searchonly_panel_label());
        // One search dialog only: the box's own (the old overlay is not mounted).
        expect(screen.getAllByRole('dialog', { name: m.common_search() })).toHaveLength(1);
    });

    test('with no box (nobody signed in) the old overlay is gone and the browser keeps ⌘F', async () => {
        render(HomePage, { data: baseData() } as never);
        const notPrevented = fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
        expect(await notPrevented).toBe(true);
        expect(screen.queryByRole('dialog', { name: m.common_search() })).toBeNull();
        expect(screen.queryByTestId('home-assistant-panel')).toBeNull();
    });
});

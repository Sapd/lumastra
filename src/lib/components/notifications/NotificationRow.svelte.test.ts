// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

/**
 * NotificationRow — how a row's `link` becomes something clickable.
 *
 * Only the routing branch is covered here, because it is the only part of this
 * component with a decision in it: three of the four `link.target` values are
 * IN-APP (resolved through `$lib/paths`' `resolve()` and SvelteKit's client
 * router), and `'url'` deliberately is not. Getting that distinction wrong is
 * invisible in a screenshot and expensive in production — an absolute URL put
 * through `resolve()` is mangled into a broken in-app path, and an external
 * anchor without `rel="noopener"` hands the opened page control of this tab
 * (reverse tabnabbing) for an address an operator typed.
 */

import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NotificationRow from './NotificationRow.svelte';
import type { InboxNotificationItem } from '$lib/schemas/notifications-types';

afterEach(cleanup);

function makeItem(overrides: Partial<InboxNotificationItem> = {}): InboxNotificationItem {
    return {
        id: 'n1',
        kind: 'admin.broadcast',
        display: { title: 'Maintenance on Sunday' },
        payload: null,
        readAt: null,
        createdAt: new Date().toISOString(),
        expiresAt: null,
        ...overrides,
    };
}

function renderRow(item: InboxNotificationItem, onStopSeries?: (seriesId: string) => void) {
    return render(NotificationRow, {
        props: {
            item,
            onMarkRead: vi.fn(),
            onRemove: vi.fn(),
            onNavigate: vi.fn(),
            ...(onStopSeries ? { onStopSeries } : {}),
        },
    });
}

describe('NotificationRow — link routing', () => {
    it('renders a target:url link as an external anchor, verbatim', () => {
        const { container } = renderRow(
            makeItem({ link: { target: 'url', url: 'https://lumastra.org/status' } }),
        );

        const anchor = container.querySelector('a');
        expect(anchor).not.toBeNull();
        // The address as stored — NOT run through `resolve()`, which would
        // prefix the app's base path onto an absolute URL.
        expect(anchor!.getAttribute('href')).toBe('https://lumastra.org/status');
        expect(anchor!.getAttribute('target')).toBe('_blank');
        // Both tokens, and this assertion is the reason this file exists:
        // `noopener` is what stops the opened page steering this tab through
        // `window.opener`.
        const rel = anchor!.getAttribute('rel') ?? '';
        expect(rel).toContain('noopener');
        expect(rel).toContain('noreferrer');
    });

    it('keeps an in-app link in-app — no new tab, no rel', () => {
        const { container } = renderRow(
            makeItem({ kind: 'request.available', link: { target: 'media', mediaId: 'm1' } }),
        );

        const anchor = container.querySelector('a');
        expect(anchor).not.toBeNull();
        expect(anchor!.getAttribute('href')).toContain('modal=m1');
        // A SPA navigation: opening the app's own modal in a new tab would drop
        // the drawer, the router state and the mark-read that rides with it.
        expect(anchor!.getAttribute('target')).toBeNull();
    });

    it('renders a url link with a rejected scheme as a non-navigable row', () => {
        const { container } = renderRow(
            makeItem({ link: { target: 'url', url: 'javascript:alert(1)' } }),
        );

        // No anchor at all — the row falls back to the mark-read button, the
        // same treatment an unrecognized future target gets. A `javascript:`
        // href would execute in this app's origin.
        expect(container.querySelector('a')).toBeNull();
        expect(container.querySelector('button')).not.toBeNull();
    });

    it('renders a linkless announcement as a readable, non-navigable row', () => {
        const { container, getByText } = renderRow(makeItem());

        expect(container.querySelector('a')).toBeNull();
        expect(getByText('Maintenance on Sunday')).toBeTruthy();
    });
});

describe('NotificationRow — Stop for this series', () => {
    const SERIES = '11111111-1111-4111-8111-111111111111';
    const episode = (over: Partial<InboxNotificationItem> = {}): InboxNotificationItem =>
        makeItem({
            kind: 'library.new_episode',
            link: { target: 'episode', mediaId: SERIES, seasonNumber: 1, episodeNumber: 2 },
            ...over,
        });

    it('offers the action on a new-episode row and passes the series id', async () => {
        const onStop = vi.fn();
        const { getByRole } = renderRow(episode(), onStop);

        await fireEvent.click(getByRole('button', { name: 'Stop for this series' }));

        expect(onStop).toHaveBeenCalledWith(SERIES);
    });

    it('keeps the action on an already-read row', () => {
        const { queryByRole } = renderRow(episode({ readAt: new Date().toISOString() }), vi.fn());
        expect(queryByRole('button', { name: 'Stop for this series' })).not.toBeNull();
    });

    it('hides the action on other kinds, without a link id, or without a handler', () => {
        const other = renderRow(makeItem({ link: { target: 'media', mediaId: 'm1' } }), vi.fn());
        expect(other.queryByRole('button', { name: 'Stop for this series' })).toBeNull();
        cleanup();

        const noId = renderRow(
            episode({ link: { target: 'episode' } as InboxNotificationItem['link'] }),
            vi.fn(),
        );
        expect(noId.queryByRole('button', { name: 'Stop for this series' })).toBeNull();
        cleanup();

        const noHandler = renderRow(episode());
        expect(noHandler.queryByRole('button', { name: 'Stop for this series' })).toBeNull();
    });
});

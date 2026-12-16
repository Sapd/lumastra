// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AdminNavCount from './AdminNavCount.svelte';

const pageStore = vi.hoisted(() => ({ set: (_: unknown): void => undefined }));
vi.mock('$app/stores', async () => {
    const { writable } = await import('svelte/store');
    const page = writable({ data: {} as Record<string, unknown> });
    pageStore.set = (value: unknown): void => page.set(value as never);
    return { page };
});

afterEach(cleanup);

async function show(path: string, arrPendingRequests: unknown): Promise<void> {
    pageStore.set({ data: { arrPendingRequests } });
    render(AdminNavCount, { path });
    await tick();
}

describe('AdminNavCount', () => {
    it('shows the pending count on the Requests entry', async () => {
        await show('/admin/requests', { count: 4, truncated: false });
        expect(screen.getByTestId('admin-nav-requests-count').textContent).toBe('4');
        expect(screen.getByText(', 4 pending')).toBeTruthy();
    });

    it('marks a truncated count as a lower bound', async () => {
        await show('/admin/requests', { count: 100, truncated: true });
        expect(screen.getByTestId('admin-nav-requests-count').textContent).toBe('100+');
    });

    it.each([
        ['zero pending', '/admin/requests', { count: 0, truncated: false }],
        ['no count (moderator, flag off or Seerr down)', '/admin/requests', null],
        ['another nav entry', '/admin/notifications', { count: 4, truncated: false }],
    ])('renders nothing for %s', async (_name, path, value) => {
        await show(path, value);
        expect(screen.queryByTestId('admin-nav-requests-count')).toBeNull();
    });

    it('renders a streamed count once it resolves, and nothing while pending or rejected', async () => {
        let resolve!: (v: unknown) => void;
        await show('/admin/requests', new Promise((r) => (resolve = r)));
        expect(screen.queryByTestId('admin-nav-requests-count')).toBeNull();
        resolve({ count: 3, truncated: false });
        await new Promise((r) => setTimeout(r, 0));
        await tick();
        expect(screen.getByTestId('admin-nav-requests-count').textContent).toBe('3');
        cleanup();

        const rejected = Promise.reject(new Error('x'));
        rejected.catch(() => undefined);
        await show('/admin/requests', rejected);
        await new Promise((r) => setTimeout(r, 0));
        expect(screen.queryByTestId('admin-nav-requests-count')).toBeNull();
    });
});

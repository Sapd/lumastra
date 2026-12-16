// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom

import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getPageDataStub, setPageDataStub, getLanguageWish, putLanguageWish, deleteLanguageWish } =
    vi.hoisted(() => {
        type PageDataStub = { data: Record<string, unknown>; url: URL };
        let stub: PageDataStub = { data: {}, url: new URL('http://localhost/') };
        return {
            getPageDataStub: () => stub,
            setPageDataStub: (next: PageDataStub) => {
                stub = next;
            },
            getLanguageWish: vi.fn(),
            putLanguageWish: vi.fn(),
            deleteLanguageWish: vi.fn(),
        };
    });
vi.mock('$app/stores', () => ({
    page: {
        subscribe: (run: (value: ReturnType<typeof getPageDataStub>) => void) => {
            run(getPageDataStub());
            return () => {};
        },
    },
}));
vi.mock('$lib/api/content', () => ({ getLanguageWish, putLanguageWish, deleteLanguageWish }));
vi.mock('$lib/stores/toast.store', () => ({ toasts: { success: vi.fn(), error: vi.fn() } }));

import LanguageWishAdmin from './LanguageWishAdmin.svelte';

const options = { audio: ['de', 'original'], subtitles: ['en', 'fr'] };
const loadedWish = {
    options,
    wish: {
        audio: ['original'],
        subtitles: ['en'],
        requestId: 5,
        updatedAt: 'x',
        own: false,
        adminSet: true,
    },
    locked: false,
};

function viewer(opts: { arrAdminTools?: boolean; isAdmin?: boolean; isModerator?: boolean }) {
    setPageDataStub({
        url: new URL('http://localhost/'),
        data: {
            arrAdminTools: opts.arrAdminTools ?? false,
            user: { isAdmin: opts.isAdmin ?? false, isModerator: opts.isModerator ?? false },
        },
    });
}

beforeEach(() => {
    getLanguageWish.mockReset();
    putLanguageWish.mockReset();
    deleteLanguageWish.mockReset();
    getLanguageWish.mockResolvedValue({ data: loadedWish, error: null, status: 200 });
});
afterEach(cleanup);

describe('LanguageWishAdmin', () => {
    it("shows an admin the title's current wish and reads it for that title", async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        const { findByTestId, getByRole } = render(LanguageWishAdmin, {
            mediaType: 'movie',
            tmdbId: '603',
        });
        await findByTestId('language-wish-admin');
        expect(getLanguageWish).toHaveBeenCalledWith(
            { mediaType: 'movie', tmdb: 603 },
            expect.any(AbortSignal),
        );
        expect((getByRole('combobox') as HTMLSelectElement).value).toBe('original');
        expect(
            (getByRole('checkbox', { name: /English/ }) as HTMLInputElement).checked,
        ).toBe(true);
    });

    it('saves what the admin picked', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        putLanguageWish.mockResolvedValue({ data: loadedWish, error: null, status: 200 });
        const { findByTestId, getByRole } = render(LanguageWishAdmin, {
            mediaType: 'tv',
            tmdbId: 1396,
        });
        await findByTestId('language-wish-admin');
        await fireEvent.change(getByRole('combobox'), { target: { value: 'de' } });
        await fireEvent.click(getByRole('checkbox', { name: /French/ }));
        await fireEvent.click(getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(putLanguageWish).toHaveBeenCalledWith({
                mediaType: 'tv',
                tmdbId: 1396,
                audio: ['de'],
                subtitles: ['en', 'fr'],
            }),
        );
    });

    it('resets a wish to the server default', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        deleteLanguageWish.mockResolvedValue({ data: null, error: null, status: 204 });
        const { findByTestId, getByRole, findByText } = render(LanguageWishAdmin, {
            mediaType: 'movie',
            tmdbId: 603,
        });
        await findByTestId('language-wish-admin');
        getLanguageWish.mockResolvedValue({
            data: { options, wish: null, locked: false },
            error: null,
            status: 200,
        });
        await fireEvent.click(getByRole('button', { name: 'Reset to default' }));
        await findByText('No wish set, the server default applies');
        expect(deleteLanguageWish).toHaveBeenCalledWith({ mediaType: 'movie', tmdb: 603 });
        // The cleared state comes from reading it back.
        expect(getLanguageWish).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['a moderator', { arrAdminTools: false, isAdmin: false, isModerator: true }],
        ['a moderator even if the flag leaked', { arrAdminTools: true, isModerator: true }],
        ['a non-admin', { arrAdminTools: false, isAdmin: false }],
        ['an admin with the flag off', { arrAdminTools: false, isAdmin: true }],
    ])('renders nothing and requests nothing for %s', async (_label, opts) => {
        viewer(opts);
        const { queryByTestId } = render(LanguageWishAdmin, { mediaType: 'movie', tmdbId: 603 });
        await Promise.resolve();
        expect(getLanguageWish).not.toHaveBeenCalled();
        expect(queryByTestId('language-wish-admin')).toBeNull();
    });

    it('stops asking after the server refuses', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        getLanguageWish.mockResolvedValue({ data: null, error: 'x', status: 404 });
        const view = render(LanguageWishAdmin, { mediaType: 'movie', tmdbId: 603 });
        await waitFor(() => expect(getLanguageWish).toHaveBeenCalledTimes(1));
        expect(view.queryByTestId('language-wish-admin')).toBeNull();
        // Another title: the server already refused, so it is not asked again.
        await view.rerender({ mediaType: 'movie', tmdbId: 604 });
        await Promise.resolve();
        expect(getLanguageWish).toHaveBeenCalledTimes(1);
        expect(view.queryByTestId('language-wish-admin')).toBeNull();
    });

    it('saving with nothing wished on either side removes the wish instead of storing an empty one', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        deleteLanguageWish.mockResolvedValue({ data: null, error: null, status: 204 });
        const { findByTestId, getByRole } = render(LanguageWishAdmin, {
            mediaType: 'movie',
            tmdbId: 603,
        });
        await findByTestId('language-wish-admin');
        await fireEvent.change(getByRole('combobox'), { target: { value: '' } });
        await fireEvent.click(getByRole('checkbox', { name: /English/ }));
        await fireEvent.click(getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(deleteLanguageWish).toHaveBeenCalledWith({ mediaType: 'movie', tmdb: 603 }),
        );
        expect(putLanguageWish).not.toHaveBeenCalled();
        await waitFor(() => expect(getLanguageWish).toHaveBeenCalledTimes(2));
    });

    it('shows what the server says after a clear, not what was assumed', async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        deleteLanguageWish.mockResolvedValue({ data: null, error: null, status: 204 });
        const { findByTestId, getByRole } = render(LanguageWishAdmin, {
            mediaType: 'movie',
            tmdbId: 603,
        });
        await findByTestId('language-wish-admin');
        // The server still holds the wish after the delete.
        await fireEvent.click(getByRole('button', { name: 'Reset to default' }));
        await waitFor(() => expect(getLanguageWish).toHaveBeenCalledTimes(2));
        expect(getByRole('button', { name: 'Reset to default' })).toBeTruthy();
        expect((getByRole('combobox') as HTMLSelectElement).value).toBe('original');
    });

    it("drops the previous title's wish when the title changes, and ignores a late save", async () => {
        viewer({ arrAdminTools: true, isAdmin: true });
        let release: (v: unknown) => void = () => {};
        putLanguageWish.mockReturnValue(new Promise((resolve) => (release = resolve)));
        const view = render(LanguageWishAdmin, { mediaType: 'movie', tmdbId: 603 });
        await view.findByTestId('language-wish-admin');
        await fireEvent.click(view.getByRole('button', { name: 'Save' }));
        // The other title's answer never arrives: the old wish must not stay on screen.
        getLanguageWish.mockReturnValue(new Promise(() => {}));
        await view.rerender({ mediaType: 'movie', tmdbId: 604 });
        await waitFor(() => expect(view.queryByTestId('language-wish-admin')).toBeNull());
        release({ data: loadedWish, error: null, status: 200 });
        await Promise.resolve();
        expect(view.queryByTestId('language-wish-admin')).toBeNull();
    });
});

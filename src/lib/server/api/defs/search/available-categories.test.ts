// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ seerrConfigured: false, requestModal: false }));

vi.mock('$lib/server/jellyseerr.js', () => ({
    jellyseerrClient: { isConfigured: () => state.seerrConfigured },
}));
vi.mock('$lib/server/config.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('$lib/server/config.js')>()),
    features: {
        get requests() {
            return state.requestModal && state.seerrConfigured;
        },
        audiobooks: false,
        liveTV: false,
        kavita: false,
        music: false,
    },
}));

import { resolveAvailableCategories } from './available-categories.js';
import type { MediaAccessBoundary } from '$lib/server/database/queries/builders/media-access-boundary.js';

const denyAll = { kind: 'denyAll' } as unknown as MediaAccessBoundary;

describe('available search categories: Requests', () => {
    beforeEach(() => {
        state.seerrConfigured = false;
        state.requestModal = false;
    });

    it('offers Requests whenever Seerr is configured, even with the request modal off', async () => {
        state.seerrConfigured = true;
        const cats = await resolveAvailableCategories(null, denyAll, false);
        expect(cats.anfragen).toBe(true);
    });

    it('does not offer Requests without Seerr', async () => {
        state.requestModal = true;
        const cats = await resolveAvailableCategories(null, denyAll, false);
        expect(cats.anfragen).toBe(false);
    });
});

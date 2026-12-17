// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** The open_dialog block: a whitelist of dialog ids, never a URL. */
import { describe, expect, it } from 'vitest';
import {
    ASSISTANT_DIALOG_HREFS,
    ASSISTANT_DIALOG_IDS,
    AssistantClientActionBlockSchema,
} from './assistant-ui.js';
import { JELLYFIN_CONNECT_URL } from '../config/hero-button-labels.js';
import { NAVIGATE_ROUTES } from './assistant-merged-tools.js';

describe('open_dialog block', () => {
    it.each([...ASSISTANT_DIALOG_IDS])('accepts %s', (dialog) => {
        expect(
            AssistantClientActionBlockSchema.safeParse({
                type: 'client_action',
                action: 'open_dialog',
                dialog,
            }).success,
        ).toBe(true);
    });

    it.each(['admin', 'https://evil.example', '/settings/connections?connect=jellyfin', ''])(
        'rejects the dialog id %j',
        (dialog) => {
            expect(
                AssistantClientActionBlockSchema.safeParse({
                    type: 'client_action',
                    action: 'open_dialog',
                    dialog,
                }).success,
            ).toBe(false);
        },
    );

    it('maps the Jellyfin dialog to the deep link Settings already handles', () => {
        expect(ASSISTANT_DIALOG_HREFS.jellyfin_connect).toBe(JELLYFIN_CONNECT_URL);
        expect(ASSISTANT_DIALOG_HREFS.subsonic_connect).toBe(
            '/settings/connections?connect=subsonic',
        );
    });

    it('keeps every route exact: no query, no fragment, no trailing slash', () => {
        for (const route of NAVIGATE_ROUTES) expect(route).toMatch(/^\/[a-z0-9/-]*$/);
    });
});

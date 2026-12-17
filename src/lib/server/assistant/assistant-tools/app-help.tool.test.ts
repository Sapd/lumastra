// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/** `app_help`: the tool output, the button and the gating of what it can answer. */
import { describe, expect, it } from 'vitest';
import { actionBlock, buildAppHelpTool } from './app-help.tool.js';
import { appHelpArgsSchema } from '../../../schemas/assistant-merged-tools.js';
import { assistantTestCtx, assistantTestUser } from './test-context.js';
import { buildAssistantTools } from './registry.js';

const body = (res: { summaryForModel: string }): Record<string, unknown> =>
    JSON.parse(res.summaryForModel);

const tool = (gates = {}) =>
    buildAppHelpTool({ gates, publicBaseUrl: 'https://lumastra.example.test' });

describe('app_help', () => {
    it('answers the Jellyfin question with steps, the real address and an open-dialog button', async () => {
        const res = await tool({ jellyfinCompat: true }).execute(
            { topic: 'jellyfin_app' },
            assistantTestCtx({ user: assistantTestUser({ username: 'alice' }) }),
        );
        const out = body(res);
        expect(out.ok).toBe(true);
        const steps = (out.steps as string[]).join('\n');
        expect(steps).toContain('https://lumastra.example.test/j');
        expect(steps).toContain('alice');
        expect(res.ui).toEqual([
            { type: 'client_action', action: 'open_dialog', dialog: 'jellyfin_connect' },
        ]);
    });

    it('writes the labels in the answer language of the context', async () => {
        const res = await tool({ jellyfinCompat: true }).execute(
            { topic: 'jellyfin_app' },
            assistantTestCtx({ locale: 'de' }),
        );
        expect((body(res).steps as string[]).join('\n')).toContain('Bestätigen');
    });

    it('accepts a topic written with spaces or other case', async () => {
        const res = await tool({ jellyfinCompat: true }).execute(
            { topic: 'Jellyfin App' },
            assistantTestCtx(),
        );
        expect(body(res).ok).toBe(true);
    });

    it('answers a page topic with a page button', async () => {
        const res = await tool().execute({ topic: 'subtitles' }, assistantTestCtx());
        expect(res.ui).toEqual([
            { type: 'client_action', action: 'navigate', href: '/settings/subtitles' },
        ]);
    });

    it('gives no button for a topic without one', async () => {
        const res = await tool({ downloads: true }).execute(
            { topic: 'downloads' },
            assistantTestCtx(),
        );
        expect(body(res)).toMatchObject({ ok: true, button: false });
        expect(res.ui).toBeUndefined();
    });

    it('refuses a topic the caller does not have, and lists what it does have', async () => {
        for (const topic of ['jellyfin_app', 'downloads', 'live_tv', 'requests']) {
            const res = await tool().execute({ topic }, assistantTestCtx());
            const out = body(res);
            expect(out).toMatchObject({ ok: false, reason: 'unknown_topic' });
            expect(res.ui).toBeUndefined();
            expect((out.topics as string[]).join('\n')).not.toContain(topic);
        }
    });

    it.each([
        ['jellyfin app', 'jellyfin_app'],
        ['How do I connect the Jellyfin app', 'jellyfin_app'],
        ['subtitle language', 'subtitles'],
        ['Untertitel Sprache', 'subtitles'],
        ['audio language', 'audio_language'],
        ['video quality', 'playback_quality'],
        ['hide my streams', 'privacy'],
    ])('maps the phrase %j to %s', async (phrase, id) => {
        const res = await tool({ jellyfinCompat: true }).execute(
            { topic: phrase },
            assistantTestCtx(),
        );
        expect(body(res)).toMatchObject({ ok: true, topic: id });
    });

    it('lists the candidates when two topics fit equally well', async () => {
        const res = await tool({ jellyfinCompat: true, subsonicCompat: true }).execute(
            { topic: 'client' },
            assistantTestCtx(),
        );
        const out = body(res);
        expect(out).toMatchObject({ ok: false, reason: 'unknown_topic' });
        expect((out.topics as string[]).length).toBeLessThan(5);
    });

    it('does not map a phrase onto a topic the caller does not have', async () => {
        const res = await tool().execute({ topic: 'jellyfin app' }, assistantTestCtx());
        expect(body(res).ok).toBe(false);
        expect(res.ui).toBeUndefined();
    });

    it('takes nothing but the topic', () => {
        expect(appHelpArgsSchema.safeParse({ topic: 'subtitles', url: 'https://x' }).success).toBe(
            false,
        );
    });
});

describe('actionBlock whitelists', () => {
    it.each([
        '/admin',
        'https://evil.example',
        '//evil.example',
        '/settings/playback?x=1',
        '/watch/1',
    ])('drops a page action to %s', (href) => {
        expect(actionBlock({ kind: 'navigate', href })).toBeNull();
    });

    it('drops a dialog that is not whitelisted', () => {
        expect(actionBlock({ kind: 'dialog', dialog: 'admin_panel' as never })).toBeNull();
    });

    it('keeps an allowlisted page and dialog', () => {
        expect(actionBlock({ kind: 'navigate', href: '/settings/playback' })).toEqual({
            type: 'client_action',
            action: 'navigate',
            href: '/settings/playback',
        });
        expect(actionBlock({ kind: 'dialog', dialog: 'subsonic_connect' })).toEqual({
            type: 'client_action',
            action: 'open_dialog',
            dialog: 'subsonic_connect',
        });
    });
});

describe('registration', () => {
    const cardBuilder = () => [];

    it('is offered with the UI tools, with the gates it was given', () => {
        const tools = buildAssistantTools({
            cardBuilder,
            appHelp: { gates: { jellyfinCompat: true } },
        });
        const found = tools.find((t) => t.name === 'app_help');
        expect(found).toBeDefined();
    });

    it('is not offered without a client that renders it', () => {
        expect(buildAssistantTools({}).map((t) => t.name)).not.toContain('app_help');
    });

    it('is not offered on a shared surface', () => {
        expect(
            buildAssistantTools({ cardBuilder, sharedSurface: true }).map((t) => t.name),
        ).not.toContain('app_help');
    });
});

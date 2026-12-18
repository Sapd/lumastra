// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The app-help registry: which topics a caller gets, what the steps quote, and
 * that every button target is on a whitelist.
 */
import { describe, expect, it } from 'vitest';
import {
    HELP_TOPICS,
    availableTopics,
    serverAddress,
    type AppHelpGates,
    type HelpContext,
} from './app-help-registry.js';
import { actionBlock } from '../assistant-tools/app-help.tool.js';
import { AssistantClientActionBlockSchema } from '../../../schemas/assistant-ui.js';

const ctx = (extra: Partial<HelpContext> = {}): HelpContext => ({
    locale: 'en',
    username: 'alice',
    publicBaseUrl: 'https://lumastra.example.test',
    ...extra,
});
const ids = (gates: AppHelpGates): string[] => availableTopics(gates).map((t) => t.id);

describe('topic availability', () => {
    it('offers only the always-on topics when nothing is enabled', () => {
        const none = ids({});
        for (const id of [
            'subtitles',
            'audio_language',
            'playback_quality',
            'language',
            'notifications',
            'privacy',
            'watchlist',
            'browse',
            'music',
            'sessions',
        ]) {
            expect(none).toContain(id);
        }
        for (const id of [
            'jellyfin_app',
            'music_app',
            'tv_signin',
            'assistant_knowledge',
            'calendar',
            'live_tv',
            'watch_together',
            'requests',
            'downloads',
            'audiobooks',
            'playlists',
            'my_stats',
        ]) {
            expect(none).not.toContain(id);
        }
    });

    it.each([
        ['jellyfin_app', { jellyfinCompat: true }],
        ['music_app', { subsonicCompat: true }],
        ['tv_signin', { deviceAuth: true }],
        ['assistant_knowledge', { assistantKnowledge: true }],
        ['calendar', { calendar: true }],
        ['live_tv', { liveTv: true }],
        ['watch_together', { watchTogether: true }],
        ['requests', { requests: true }],
        ['downloads', { downloads: true }],
        ['audiobooks', { audiobooks: true }],
        ['playlists', { playlists: true }],
        ['my_stats', { personalStats: true }],
    ] as const)('%s appears only with its gate', (id, gate) => {
        expect(ids({})).not.toContain(id);
        expect(ids({ ...gate })).toContain(id);
        expect(ids({ ...gate, [Object.keys(gate)[0]]: false })).not.toContain(id);
    });

    it('never offers downloads without the permission, nor Live TV when it is off for the user', () => {
        const everythingElse: AppHelpGates = {
            jellyfinCompat: true,
            requests: true,
            calendar: true,
        };
        expect(ids({ ...everythingElse, downloads: false })).not.toContain('downloads');
        expect(ids({ ...everythingElse, liveTv: false })).not.toContain('live_tv');
    });

    it('has unique ids', () => {
        const all = HELP_TOPICS.map((t) => t.id);
        expect(new Set(all).size).toBe(all.length);
    });
});

describe('every topic', () => {
    const open: AppHelpGates = {
        jellyfinCompat: true,
        subsonicCompat: true,
        deviceAuth: true,
        calendar: true,
        liveTv: true,
        watchTogether: true,
        requests: true,
        downloads: true,
        assistantKnowledge: true,
        audiobooks: true,
        playlists: true,
        personalStats: true,
    };

    it.each(HELP_TOPICS.map((t) => [t.id, t] as const))(
        '%s has steps in both languages and a whitelisted button',
        (_id, topic) => {
            for (const locale of ['en', 'de'] as const) {
                const steps = topic.steps(ctx({ locale }));
                expect(steps.length).toBeGreaterThan(0);
                for (const step of steps) {
                    expect(step.trim()).not.toBe('');
                    // A message that does not exist in the locale comes back as its key.
                    expect(step).not.toMatch(
                        /\b(settings|jellyfin|downloads|watch_party)_[a-z_]+\b/,
                    );
                }
            }
            if (topic.action) {
                const block = actionBlock(topic.action);
                expect(block).not.toBeNull();
                expect(AssistantClientActionBlockSchema.safeParse(block).success).toBe(true);
            }
            expect(topic.available(open)).toBe(true);
        },
    );

    it('quotes the labels in the answer language', () => {
        const topic = HELP_TOPICS.find((t) => t.id === 'audio_language')!;
        const en = topic.steps(ctx({ locale: 'en' })).join(' ');
        const de = topic.steps(ctx({ locale: 'de' })).join(' ');
        expect(en).toContain('"Default audio language"');
        expect(en).toContain('"Playback"');
        expect(de).not.toContain('"Default audio language"');
        expect(de).toContain('Wiedergabe');
    });
});

describe('jellyfin_app', () => {
    const topic = HELP_TOPICS.find((t) => t.id === 'jellyfin_app')!;

    it('gives the public URL plus /j, the user name and the Quick Connect steps', () => {
        const text = topic.steps(ctx()).join('\n');
        expect(text).toContain('https://lumastra.example.test/j');
        expect(text).toContain('alice');
        expect(text).toContain('"Quick Connect"');
        expect(text).toContain('"Approve"');
        expect(text).toContain('"Set up a Jellyfin app"');
        expect(text).toContain('"Client Password"');
    });

    it('opens the Jellyfin dialog', () => {
        expect(topic.action).toEqual({ kind: 'dialog', dialog: 'jellyfin_connect' });
    });

    it('falls back to a described address when no public URL is configured', () => {
        const text = topic.steps(ctx({ publicBaseUrl: '' })).join('\n');
        expect(text).toContain('/j');
        expect(text).toContain('address you use to open Lumastra');
    });

    it('tells the model to give no invented example address or port when no public URL is set', () => {
        const unset = topic.steps(ctx({ publicBaseUrl: '' })).join('\n');
        expect(unset).toContain('Give no example address or port');
        expect(unset).not.toMatch(/:8096|your-server/);
        const set = topic.steps(ctx()).join('\n');
        expect(set).not.toContain('Give no example address or port');
    });

    it('speaks German labels for a German answer', () => {
        const text = topic.steps(ctx({ locale: 'de' })).join('\n');
        expect(text).toContain('Bestätigen');
        expect(text).toContain('Client-Passwort');
    });
});

describe('serverAddress', () => {
    it('appends the path to the public URL', () => {
        expect(serverAddress(ctx(), '/subsonic')).toBe('https://lumastra.example.test/subsonic');
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { HOME_CHIP_FIXED_KEYS, HOME_CHIP_HISTORY_TEMPLATES } from '$lib/schemas/assistant-ui.js';
import type {
    AssistantChangeBlock,
    AssistantPendingActionBlock,
} from '$lib/schemas/assistant-ui.js';
import { assistantHistoryToSend, ASSISTANT_IDLE_RESET_MS } from '$lib/api/ai.js';
import {
    changeText,
    chipLabel,
    isSafeAssistantHref,
    playTargetOverride,
    pendingActionText,
    titleList,
    toolStatusLabel,
} from './assistant-ui-text.js';

const pending = (
    kind: AssistantPendingActionBlock['kind'],
    display: AssistantPendingActionBlock['display'],
): AssistantPendingActionBlock => ({
    type: 'pending_action',
    id: 'a',
    kind,
    summary: 'fallback summary',
    display,
    expiresAt: 0,
});

describe('chipLabel', () => {
    it('has a text for every fixed chip and every history template', () => {
        for (const key of HOME_CHIP_FIXED_KEYS) {
            expect(chipLabel({ kind: 'fixed', key }).length).toBeGreaterThan(3);
        }
        for (const template of HOME_CHIP_HISTORY_TEMPLATES) {
            const label = chipLabel({ kind: 'history', template, title: 'The Long Harbour' });
            expect(label.length).toBeGreaterThan(3);
        }
        expect(
            chipLabel({ kind: 'history', template: 'continue', title: 'The Long Harbour' }),
        ).toContain('The Long Harbour');
        expect(chipLabel({ kind: 'ai', text: 'A short film tonight' })).toBe(
            'A short film tonight',
        );
    });
});

describe('action card text', () => {
    it('says what each pending action will do, with the titles', () => {
        expect(
            pendingActionText(pending('watchlist', { titles: ['A', 'B'], op: 'add' })),
        ).toContain('A, B');
        expect(pendingActionText(pending('watchlist', { titles: ['A'], op: 'remove' }))).not.toBe(
            pendingActionText(pending('watchlist', { titles: ['A'], op: 'add' })),
        );
        expect(
            pendingActionText(pending('mark_watched', { titles: ['A'], watched: false })),
        ).not.toBe(pendingActionText(pending('mark_watched', { titles: ['A'], watched: true })));
        expect(pendingActionText(pending('set_rating', { titles: ['A'], rating: 8 }))).toContain(
            '8',
        );
        expect(
            pendingActionText(pending('set_rating', { titles: ['A'], rating: null })),
        ).not.toContain('/10');
        expect(pendingActionText(pending('create_request', { titles: ['Dawn (2024)'] }))).toContain(
            'Dawn (2024)',
        );
        expect(
            pendingActionText(
                pending('play_on_device', { titles: ['A'], device: 'Living Room TV' }),
            ),
        ).toContain('Living Room TV');
    });

    it('describes a change that happened', () => {
        const change = (
            kind: AssistantChangeBlock['kind'],
            display: AssistantChangeBlock['display'],
        ): AssistantChangeBlock => ({ type: 'change', kind, summary: 's', display });
        expect(changeText(change('watchlist', { titles: ['A'], op: 'add' }))).toContain('A');
        expect(changeText(change('set_rating', { titles: ['A'], rating: 9 }))).toContain('9');
    });

    it('names at most five titles', () => {
        expect(titleList(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toBe('a, b, c, d, e +2');
    });
});

describe('toolStatusLabel', () => {
    it('has a specific line for the merged tools and a generic one for anything else', () => {
        const generic = toolStatusLabel('something_new');
        for (const tool of [
            'search_media',
            'similar_to',
            'get_history',
            'get_lists',
            'tv_guide',
            'play',
        ]) {
            expect(toolStatusLabel(tool)).not.toBe(generic);
        }
    });
});

describe('isSafeAssistantHref', () => {
    it('follows a play link only to the player', () => {
        expect(isSafeAssistantHref('play', '/watch/11111111-1111-4111-8111-111111111111')).toBe(
            true,
        );
        for (const href of [
            '/admin',
            '//evil.example/watch/1',
            'https://evil.example/watch/1',
            '/watch/1/../../admin',
            '/watch/1?next=/admin',
            'javascript:alert(1)',
            '/watch/',
        ]) {
            expect(isSafeAssistantHref('play', href), href).toBe(false);
        }
    });

    it('follows a navigate link only to an allowlisted page', () => {
        expect(isSafeAssistantHref('navigate', '/browse')).toBe(true);
        expect(isSafeAssistantHref('navigate', '/admin')).toBe(false);
        expect(isSafeAssistantHref('navigate', '/browse?x=1')).toBe(false);
        expect(isSafeAssistantHref('navigate', '/watch/1')).toBe(false);
    });
});

describe('assistantHistoryToSend', () => {
    const at = (minutesAgo: number, now: number) => new Date(now - minutesAgo * 60_000);
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    const turns = (minutesAgo: number) =>
        Array.from({ length: 10 }, (_, i) => ({
            role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
            content: `turn ${i}`,
            timestamp: at(minutesAgo, now),
        }));

    it('sends the last turns of a conversation that is still going', () => {
        const sent = assistantHistoryToSend(turns(5), 6, now);
        expect(sent).toHaveLength(6);
        expect(sent[5]).toEqual({ role: 'assistant', content: 'turn 9' });
    });

    it('sends nothing once the conversation sat idle for more than 30 minutes', () => {
        expect(ASSISTANT_IDLE_RESET_MS).toBe(30 * 60 * 1000);
        expect(assistantHistoryToSend(turns(31), 10, now)).toEqual([]);
        expect(assistantHistoryToSend(turns(29), 10, now)).toHaveLength(10);
    });

    it('sends nothing for an empty conversation', () => {
        expect(assistantHistoryToSend([], 10, now)).toEqual([]);
    });
});

describe('playTargetOverride', () => {
    const SERIES = '11111111-1111-4111-8111-111111111111';
    const EPISODE = '22222222-2222-4222-8222-222222222222';

    it('plays the episode an episode card links, not its series', () => {
        expect(playTargetOverride(`/watch/${EPISODE}`, SERIES)).toBe(EPISODE);
    });

    it('leaves a card whose link names its own item, or has none, to the card key', () => {
        expect(playTargetOverride(`/watch/${SERIES}`, SERIES)).toBeNull();
        expect(playTargetOverride(undefined, SERIES)).toBeNull();
        expect(playTargetOverride('', SERIES)).toBeNull();
    });

    it('ignores a link that is not a player link', () => {
        expect(playTargetOverride('https://evil.example/watch/1', SERIES)).toBeNull();
        expect(playTargetOverride('/admin', SERIES)).toBeNull();
    });
});

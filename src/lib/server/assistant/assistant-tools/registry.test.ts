// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the capability gating in `buildAssistantTools`.
 *
 * The write tools are gated by ABSENCE — a tool the model is never shown cannot
 * be called, however a prompt steers it. That property is only worth anything
 * if the default really is "off", so it is asserted here rather than assumed.
 */
import { describe, it, expect } from 'vitest';
import { buildAssistantTools } from './registry.js';
import { buildToolParameters } from './to-openai-schema.js';
import { ASSISTANT_TOOL_NAMES } from '../../../schemas/assistant-tools.js';

/** Every tool with a write class: direct edits and confirmed-class proposals. */
const WRITE_TOOLS: string[] = [
    ASSISTANT_TOOL_NAMES.PLAY,
    ASSISTANT_TOOL_NAMES.EDIT_WATCHLIST,
    ASSISTANT_TOOL_NAMES.SET_RATING,
    ASSISTANT_TOOL_NAMES.MARK_WATCHED,
    ASSISTANT_TOOL_NAMES.CREATE_REQUEST,
];
const UI_TOOLS: string[] = [
    ASSISTANT_TOOL_NAMES.SHOW_CARDS,
    ASSISTANT_TOOL_NAMES.SUGGEST_FOLLOWUPS,
    ASSISTANT_TOOL_NAMES.NAVIGATE,
];
const cardBuilder = () => [];

const names = (opts: Parameters<typeof buildAssistantTools>[0] = {}): string[] =>
    buildAssistantTools(opts).map((t) => t.name);

describe('buildAssistantTools — write-action gating', () => {
    it('offers NO write tool by default', () => {
        const defaults = names();
        for (const tool of WRITE_TOOLS) expect(defaults).not.toContain(tool);
        expect(defaults).not.toContain(ASSISTANT_TOOL_NAMES.LIST_PEOPLE_AND_DEVICES);
        // …while the read tools are still there, i.e. the default is not empty.
        expect(defaults).toContain(ASSISTANT_TOOL_NAMES.SEARCH_MEDIA);
    });

    it('marks every write tool with a write class, and no other tool', () => {
        const all = buildAssistantTools({
            writeActionsEnabled: true,
            requestWritesEnabled: true,
            devicesEnabled: true,
            cardBuilder,
        });
        const classed = all.filter((t) => t.writeClass !== undefined).map((t) => t.name);
        expect(classed.sort()).toEqual([...WRITE_TOOLS].sort());
        const byName = new Map(all.map((t) => [t.name, t.writeClass]));
        // Never executes in the proposing turn:
        expect(byName.get(ASSISTANT_TOOL_NAMES.CREATE_REQUEST)).toBe('confirmed');
        expect(byName.get(ASSISTANT_TOOL_NAMES.PLAY)).toBe('confirmed');
        // Small, reversible edits of the caller's own data:
        expect(byName.get(ASSISTANT_TOOL_NAMES.EDIT_WATCHLIST)).toBe('direct');
        expect(byName.get(ASSISTANT_TOOL_NAMES.MARK_WATCHED)).toBe('direct');
        expect(byName.get(ASSISTANT_TOOL_NAMES.SET_RATING)).toBe('direct');
    });

    it('adds the own-data writes and play when writes are enabled', () => {
        const enabled = names({ writeActionsEnabled: true });
        expect(enabled).toContain(ASSISTANT_TOOL_NAMES.EDIT_WATCHLIST);
        expect(enabled).toContain(ASSISTANT_TOOL_NAMES.SET_RATING);
        expect(enabled).toContain(ASSISTANT_TOOL_NAMES.MARK_WATCHED);
        expect(enabled).toContain(ASSISTANT_TOOL_NAMES.PLAY);
        // …but not the one that orders a download.
        expect(enabled).not.toContain(ASSISTANT_TOOL_NAMES.CREATE_REQUEST);
        // …and no device list without device remote control.
        expect(enabled).not.toContain(ASSISTANT_TOOL_NAMES.LIST_PEOPLE_AND_DEVICES);
    });

    it('lists devices only with writes AND device remote control', () => {
        expect(names({ devicesEnabled: true })).not.toContain(
            ASSISTANT_TOOL_NAMES.LIST_PEOPLE_AND_DEVICES,
        );
        expect(names({ writeActionsEnabled: true, devicesEnabled: true })).toContain(
            ASSISTANT_TOOL_NAMES.LIST_PEOPLE_AND_DEVICES,
        );
    });

    it('never offers create_request without the write flag, even with permission', () => {
        expect(names({ requestWritesEnabled: true })).not.toContain(
            ASSISTANT_TOOL_NAMES.CREATE_REQUEST,
        );
    });

    it('offers create_request only when both gates are open', () => {
        expect(names({ writeActionsEnabled: true, requestWritesEnabled: true })).toContain(
            ASSISTANT_TOOL_NAMES.CREATE_REQUEST,
        );
    });

    it('offers the UI tools only when the caller can render them', () => {
        for (const tool of UI_TOOLS) expect(names()).not.toContain(tool);
        const withUi = names({ cardBuilder });
        for (const tool of UI_TOOLS) expect(withUi).toContain(tool);
    });

    it('leaves out a merged tool that would have no enabled branch', () => {
        expect(names()).not.toContain(ASSISTANT_TOOL_NAMES.SEARCH_BOOKS);
        expect(names()).not.toContain(ASSISTANT_TOOL_NAMES.TV_GUIDE);
        expect(names({ booksEnabled: true })).toContain(ASSISTANT_TOOL_NAMES.SEARCH_BOOKS);
        expect(names({ liveTvAllowed: true })).toContain(ASSISTANT_TOOL_NAMES.TV_GUIDE);
    });

    it('produces a flat, provider-safe parameter schema for every tool', () => {
        const all = buildAssistantTools({
            liveTvAllowed: true,
            audiobooksEnabled: true,
            booksEnabled: true,
            streamsViewable: true,
            calendarViewable: true,
            writeActionsEnabled: true,
            requestWritesEnabled: true,
            devicesEnabled: true,
            cardBuilder,
        });
        for (const tool of all) {
            const params = buildToolParameters(tool);
            expect(params.type, tool.name).toBe('object');
            expect(params, tool.name).not.toHaveProperty('$defs');
            expect(params, tool.name).not.toHaveProperty('$schema');
            expect(JSON.stringify(params), tool.name).not.toContain('$ref');
        }
        // The write schemas are strict: an extra key (a hallucinated
        // `mediaId`, a `confirmed: true`) must be rejected, not ignored.
        for (const tool of all.filter((t) => WRITE_TOOLS.includes(t.name))) {
            expect(buildToolParameters(tool).additionalProperties, tool.name).toBe(false);
        }
    });

    it('no tool accepts a "confirmed" argument: the model cannot confirm anything', () => {
        const all = buildAssistantTools({
            writeActionsEnabled: true,
            requestWritesEnabled: true,
            devicesEnabled: true,
            cardBuilder,
        });
        for (const tool of all) {
            const props = Object.keys((buildToolParameters(tool).properties as object) ?? {});
            expect(props, tool.name).not.toContain('confirmed');
            expect(tool.argsSchema.safeParse({ title: 'X', confirmed: true }).success).toBe(
                // Strict write schemas reject it; read schemas strip unknown keys.
                tool.writeClass === undefined && tool.argsSchema.safeParse({ title: 'X' }).success,
            );
        }
    });

    it('registers every tool name exactly once', () => {
        const all = names({
            liveTvAllowed: true,
            audiobooksEnabled: true,
            booksEnabled: true,
            streamsViewable: true,
            calendarViewable: true,
            socialWatchHistoryViewable: true,
            personalStatsEnabled: true,
            textToSoundEnabled: true,
            writeActionsEnabled: true,
            requestWritesEnabled: true,
            devicesEnabled: true,
            cardBuilder,
        });
        expect(new Set(all).size).toBe(all.length);
    });
});

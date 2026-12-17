// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

/**
 * The knowledge page shows what the server says the assistant reads, and every
 * change goes to the server before the page changes. Example titles are invented.
 */

import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AssistantKnowledgeResponse } from '$lib/schemas/assistant-knowledge.js';

const initial = (): AssistantKnowledgeResponse => ({
    enabled: true,
    featureOn: true,
    sections: [
        {
            key: 'likes',
            title: 'Ratings',
            lines: [
                { key: 'likes:a', text: '"Salt Harbour" 9' },
                { key: 'likes:b', text: '"Iron Meadow" 8' },
            ],
        },
        {
            key: 'music',
            title: 'Music',
            lines: [{ key: 'music:skips', text: 'skips 12% of 300 tracks' }],
        },
    ],
    sources: ['watch_history', 'ratings'],
});

const api = vi.hoisted(() => ({
    getAssistantKnowledge: vi.fn(),
    updateAssistantKnowledge: vi.fn(),
    forgetAssistantKnowledge: vi.fn(),
}));
vi.mock('$lib/api/user', () => api);

import AssistantKnowledgeSection from './AssistantKnowledgeSection.svelte';

function server(state: AssistantKnowledgeResponse): void {
    api.getAssistantKnowledge.mockResolvedValue({ data: state, error: null, status: 200 });
}

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe('AssistantKnowledgeSection', () => {
    test('shows the intro, every section with its lines, and the data sources', async () => {
        server(initial());
        render(AssistantKnowledgeSection);
        expect(await screen.findByText('"Salt Harbour" 9')).toBeTruthy();
        expect(screen.getByText('"Iron Meadow" 8')).toBeTruthy();
        expect(screen.getByText('skips 12% of 300 tracks')).toBeTruthy();
        expect(screen.getByText(/reads with every question/i)).toBeTruthy();
        expect(screen.getByText(/when you ask it directly.*it still looks that up/i)).toBeTruthy();
        expect(screen.getByText('Your watch history')).toBeTruthy();
        expect(screen.getByText('Your ratings')).toBeTruthy();
        expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    });

    test('says so when the feature is not available, with no controls', async () => {
        server({ enabled: true, featureOn: false, sections: [], sources: [] });
        render(AssistantKnowledgeSection);
        expect(await screen.findByText(/not available/i)).toBeTruthy();
        expect(screen.queryByRole('switch')).toBeNull();
        expect(screen.queryByText('Forget everything')).toBeNull();
    });

    test('offers a retry when loading fails', async () => {
        api.getAssistantKnowledge.mockResolvedValueOnce({ data: null, error: 'boom', status: 500 });
        render(AssistantKnowledgeSection);
        expect((await screen.findByRole('alert')).textContent).toMatch(/could not load/i);
        server(initial());
        await fireEvent.click(screen.getByRole('button', { name: /retry/i }));
        expect(await screen.findByText('"Salt Harbour" 9')).toBeTruthy();
    });

    test('the switch sends enabled=false and shows the off state the server answers', async () => {
        server(initial());
        api.updateAssistantKnowledge.mockResolvedValue({
            data: { ...initial(), enabled: false, sections: [] },
            error: null,
            status: 200,
        });
        render(AssistantKnowledgeSection);
        await screen.findByText('"Salt Harbour" 9');
        await fireEvent.click(screen.getByRole('switch'));
        await waitFor(() =>
            expect(api.updateAssistantKnowledge).toHaveBeenCalledWith({ enabled: false }),
        );
        expect(await screen.findByText(/reads nothing about you/i)).toBeTruthy();
        expect(screen.queryByText('"Salt Harbour" 9')).toBeNull();
        expect(screen.getByRole('status').textContent).toMatch(/no longer reads any of this/i);
    });

    test('deleting a line sends its key and shows the list the server answers', async () => {
        server(initial());
        const after = initial();
        after.sections[0].lines = [after.sections[0].lines[1]];
        api.updateAssistantKnowledge.mockResolvedValue({ data: after, error: null, status: 200 });
        render(AssistantKnowledgeSection);
        await screen.findByText('"Salt Harbour" 9');
        await fireEvent.click(
            screen.getByRole('button', { name: 'Delete this line: "Salt Harbour" 9' }),
        );
        await waitFor(() =>
            expect(api.updateAssistantKnowledge).toHaveBeenCalledWith({ hideItem: 'likes:a' }),
        );
        await waitFor(() => expect(screen.queryByText('"Salt Harbour" 9')).toBeNull());
        expect(screen.getByText('"Iron Meadow" 8')).toBeTruthy();
        expect(screen.getByRole('status').textContent).toMatch(/line deleted/i);
    });

    test('deleting a section sends its key', async () => {
        server(initial());
        api.updateAssistantKnowledge.mockResolvedValue({
            data: { ...initial(), sections: [initial().sections[0]] },
            error: null,
            status: 200,
        });
        render(AssistantKnowledgeSection);
        await screen.findByText('skips 12% of 300 tracks');
        await fireEvent.click(
            screen.getByRole('button', { name: 'Delete the whole section Music' }),
        );
        await waitFor(() =>
            expect(api.updateAssistantKnowledge).toHaveBeenCalledWith({ hideSection: 'music' }),
        );
        await waitFor(() => expect(screen.queryByText('skips 12% of 300 tracks')).toBeNull());
    });

    test('keeps the list and says so when a change cannot be saved', async () => {
        server(initial());
        api.updateAssistantKnowledge.mockResolvedValue({ data: null, error: 'x', status: 500 });
        render(AssistantKnowledgeSection);
        await screen.findByText('"Salt Harbour" 9');
        await fireEvent.click(
            screen.getByRole('button', { name: 'Delete this line: "Salt Harbour" 9' }),
        );
        expect((await screen.findByRole('alert')).textContent).toMatch(/could not save/i);
        expect(screen.getByText('"Salt Harbour" 9')).toBeTruthy();
    });

    test('restore sends restoreAll', async () => {
        server(initial());
        api.updateAssistantKnowledge.mockResolvedValue({
            data: initial(),
            error: null,
            status: 200,
        });
        render(AssistantKnowledgeSection);
        await screen.findByText('"Salt Harbour" 9');
        await fireEvent.click(screen.getByRole('button', { name: 'Restore deleted lines' }));
        await waitFor(() =>
            expect(api.updateAssistantKnowledge).toHaveBeenCalledWith({ restoreAll: true }),
        );
    });

    test('forget opens a confirmation first, and nothing is sent before it is confirmed', async () => {
        server(initial());
        render(AssistantKnowledgeSection);
        await screen.findByText('"Salt Harbour" 9');
        await fireEvent.click(screen.getByRole('button', { name: 'Forget everything' }));
        const dialog = await screen.findByRole('alertdialog');
        expect(dialog.textContent).toMatch(/Forget everything\?/);
        expect(api.forgetAssistantKnowledge).not.toHaveBeenCalled();
        await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(api.forgetAssistantKnowledge).not.toHaveBeenCalled();
    });

    test('forget with the chat-history box sends chatHistory=true and reloads', async () => {
        server(initial());
        api.forgetAssistantKnowledge.mockResolvedValue({
            data: { forgotten: true, chatHistoryDeleted: true },
            error: null,
            status: 200,
        });
        render(AssistantKnowledgeSection);
        await screen.findByText('"Salt Harbour" 9');
        await fireEvent.click(screen.getByRole('button', { name: 'Forget everything' }));
        const dialog = await screen.findByRole('alertdialog');
        await fireEvent.click(screen.getByLabelText(/delete my chat history/i));
        const confirm = dialog.querySelector('button.variant-filled-error') as HTMLButtonElement;
        await fireEvent.click(confirm);
        await waitFor(() => expect(api.forgetAssistantKnowledge).toHaveBeenCalledWith(true));
        await waitFor(() => expect(api.getAssistantKnowledge).toHaveBeenCalledTimes(2));
        expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    test('forget without the box keeps the chat history', async () => {
        server(initial());
        api.forgetAssistantKnowledge.mockResolvedValue({
            data: { forgotten: true, chatHistoryDeleted: false },
            error: null,
            status: 200,
        });
        render(AssistantKnowledgeSection);
        await screen.findByText('"Salt Harbour" 9');
        await fireEvent.click(screen.getByRole('button', { name: 'Forget everything' }));
        const dialog = await screen.findByRole('alertdialog');
        await fireEvent.click(
            dialog.querySelector('button.variant-filled-error') as HTMLButtonElement,
        );
        await waitFor(() => expect(api.forgetAssistantKnowledge).toHaveBeenCalledWith(false));
    });
    test('shows the profile note with its guess label and "Write it again" clears it', async () => {
        const note = 'This viewer seems to like calm dramas.';
        const withNote: AssistantKnowledgeResponse = {
            ...initial(),
            sections: [
                {
                    key: 'narrative',
                    title: 'Profile note',
                    lines: [{ key: 'narrative:text', text: note }],
                },
                ...initial().sections,
            ],
        };
        server(withNote);
        api.updateAssistantKnowledge.mockResolvedValue({
            data: initial(),
            error: null,
            status: 200,
        });
        render(AssistantKnowledgeSection);
        expect(await screen.findByText(note)).toBeTruthy();
        expect(screen.getByText('A guess from your viewing, may be wrong')).toBeTruthy();
        // The note has no per-line delete button, only the section one.
        expect(screen.queryByRole('button', { name: new RegExp(note) })).toBeNull();

        await fireEvent.click(screen.getByRole('button', { name: 'Write it again' }));
        await waitFor(() =>
            expect(api.updateAssistantKnowledge).toHaveBeenCalledWith({
                regenerateNarrative: true,
            }),
        );
        await waitFor(() => expect(screen.queryByText(note)).toBeNull());
    });
});

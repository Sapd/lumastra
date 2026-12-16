// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
import { render, screen, cleanup, fireEvent } from '@testing-library/svelte';
import { afterEach, expect, test, vi } from 'vitest';
import LanguageWishPicker from './LanguageWishPicker.svelte';

afterEach(cleanup);

const options = { audio: ['de', 'original'], subtitles: ['en', 'fr'] };

test('offers the audio choices with Original language named, and the subtitle languages', () => {
    render(LanguageWishPicker, {
        props: { options, audio: 'de', subtitles: [], onchange: vi.fn() },
    });
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['', 'de', 'original']);
    expect(select.value).toBe('de');
    expect([...select.options].map((o) => o.textContent?.trim())).toContain('Original language');
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
});

test('reports an audio change and keeps the chosen subtitles', async () => {
    const onchange = vi.fn();
    render(LanguageWishPicker, {
        props: { options, audio: 'de', subtitles: ['en'], onchange },
    });
    await fireEvent.change(screen.getByRole('combobox'), { target: { value: 'original' } });
    expect(onchange).toHaveBeenCalledWith({ audio: 'original', subtitles: ['en'] });
});

test('reports subtitle toggles', async () => {
    const onchange = vi.fn();
    render(LanguageWishPicker, {
        props: { options, audio: 'de', subtitles: ['en'], onchange },
    });
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, false]);
    await fireEvent.click(boxes[1]);
    expect(onchange).toHaveBeenLastCalledWith({ audio: 'de', subtitles: ['en', 'fr'] });
    await fireEvent.click(boxes[0]);
    expect(onchange).toHaveBeenLastCalledWith({ audio: 'de', subtitles: [] });
});

test('has no subtitle block when the server wants no subtitles', () => {
    render(LanguageWishPicker, {
        props: {
            options: { audio: ['original'], subtitles: [] },
            audio: 'original',
            subtitles: [],
            onchange: vi.fn(),
        },
    });
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
});

test('always offers the server default, and keeps a value the server no longer offers', () => {
    render(LanguageWishPicker, {
        props: { options, audio: 'ja', subtitles: [], onchange: vi.fn() },
    });
    const values = [...(screen.getByRole('combobox') as HTMLSelectElement).options].map(
        (o) => o.value,
    );
    expect(values).toEqual(['', 'de', 'original', 'ja']);
});

test('starts on the server default when nothing is stored', () => {
    render(LanguageWishPicker, { props: { options, audio: '', subtitles: [], onchange: vi.fn() } });
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('');
    expect(screen.getByRole('combobox').textContent).toContain('Server default');
});

test('a locked picker is read-only and says why', () => {
    render(LanguageWishPicker, {
        props: { options, audio: 'de', subtitles: ['en'], locked: true, onchange: vi.fn() },
    });
    expect((screen.getByRole('combobox') as HTMLSelectElement).disabled).toBe(true);
    for (const box of screen.getAllByRole('checkbox')) {
        expect((box as HTMLInputElement).disabled).toBe(true);
    }
    expect(screen.getByTestId('language-wish-locked').textContent).toContain(
        'Languages for this title are already set.',
    );
});

test('an unlocked picker shows no note', () => {
    render(LanguageWishPicker, { props: { options, audio: '', subtitles: [], onchange: vi.fn() } });
    expect(screen.queryByTestId('language-wish-locked')).toBeNull();
});

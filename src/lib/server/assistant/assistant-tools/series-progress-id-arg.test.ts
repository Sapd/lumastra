// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { AssistantMovieRow } from '../../database/queries/assistant-rag.queries.js';
import { resolveSeriesIdArg } from './series-progress.tool.js';

const UUID = '7d3f1c2e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const surfaced = new Map<string, AssistantMovieRow>([
    ['1100:series', { media_id: UUID, media_type: 'tv' } as AssistantMovieRow],
    [
        '603:movie',
        {
            media_id: 'b1e2c3d4-0000-4000-8000-000000000000',
            media_type: 'movie',
        } as AssistantMovieRow,
    ],
]);

describe('resolveSeriesIdArg', () => {
    it('keeps a uuid', () => {
        expect(resolveSeriesIdArg(UUID, undefined)).toBe(UUID);
    });

    it('resolves a ref the model saw in this request', () => {
        expect(resolveSeriesIdArg('1100:series', surfaced)).toBe(UUID);
    });

    it('resolves a bare provider id as a series ref (Qwen sent "1100" on 2026-12-17)', () => {
        expect(resolveSeriesIdArg('1100', surfaced)).toBe(UUID);
    });

    it('returns null for a ref no tool surfaced, a movie ref, or nothing', () => {
        expect(resolveSeriesIdArg('9999:series', surfaced)).toBeNull();
        expect(resolveSeriesIdArg('603:movie', surfaced)).toBeNull();
        expect(resolveSeriesIdArg('', surfaced)).toBeNull();
        expect(resolveSeriesIdArg(undefined, surfaced)).toBeNull();
    });
});

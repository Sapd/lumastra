// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StallQualityOffer from './StallQualityOffer.svelte';

afterEach(() => {
    cleanup();
});

const PROFILE = { maxBitrate: 4_000_000, width: 1280, height: 720, label: '720p - 4 Mbps' };

describe('StallQualityOffer', () => {
    it('renders nothing without a profile', () => {
        const { queryByTestId } = render(StallQualityOffer, { profile: null });
        expect(queryByTestId('stall-quality-offer')).toBeNull();
    });

    it('names the offered profile and calls accept / dismiss', async () => {
        const onaccept = vi.fn();
        const ondismiss = vi.fn();
        const { getByTestId } = render(StallQualityOffer, {
            profile: PROFILE,
            onaccept,
            ondismiss,
        });

        expect(getByTestId('stall-quality-accept').textContent).toContain('720p - 4 Mbps');
        await fireEvent.click(getByTestId('stall-quality-accept'));
        expect(onaccept).toHaveBeenCalledOnce();
        await fireEvent.click(getByTestId('stall-quality-dismiss'));
        expect(ondismiss).toHaveBeenCalledOnce();
    });
});

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { arrRequestNoticeTitle, cleanExternalText } from './arr-request-notice-text.js';
import { composePushContent } from './push/push-content-text.js';

describe('cleanExternalText', () => {
    it('removes control and bidi characters and collapses whitespace', () => {
        const noisy = ['  a', String.fromCharCode(0x202e), 'b', String.fromCharCode(0), 'c\n\td', String.fromCharCode(0x200b), 'e  '].join('');
        expect(cleanExternalText(noisy, 50)).toBe('a b c d e');
    });
    it('shortens with an ellipsis and never splits a character', () => {
        const out = cleanExternalText('😀'.repeat(10), 5);
        expect(Array.from(out)).toHaveLength(5);
        expect(out.endsWith('…')).toBe(true);
    });
    it('is empty for non-strings', () => {
        expect(cleanExternalText(null, 5)).toBe('');
    });
});

describe('arrRequestNoticeTitle', () => {
    it('renders in each locale, with grammatical fallbacks', () => {
        expect(arrRequestNoticeTitle({ requester: 'Alice', title: 'Film' }, 'en')).toBe(
            'New request from Alice: Film',
        );
        expect(arrRequestNoticeTitle({ requester: 'Alice', title: 'Film' }, 'de')).toBe(
            'Neue Anfrage von Alice: Film',
        );
        expect(arrRequestNoticeTitle({ requester: '', title: '' }, 'de')).toBe(
            'Neue Anfrage von jemandem: ein Titel',
        );
    });
});

describe('inbox rendering of the notice', () => {
    const payload = { title: 'baked', arrRequestId: 4, arrRequester: 'Alice', arrTitle: 'Film' };
    it('renders per reader locale from the structured fields', () => {
        expect(composePushContent('admin.broadcast', payload, 'de').title).toBe(
            'Neue Anfrage von Alice: Film',
        );
        expect(composePushContent('admin.broadcast', payload, 'en').title).toBe(
            'New request from Alice: Film',
        );
    });
    it('an ordinary broadcast keeps the admin text verbatim', () => {
        expect(composePushContent('admin.broadcast', { title: 'Hi', body: 'b' }, 'de')).toEqual({
            title: 'Hi',
            body: 'b',
        });
    });
});

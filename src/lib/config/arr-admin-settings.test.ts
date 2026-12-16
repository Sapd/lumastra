// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { configSchema, validateSettingFormat, validateSettingValue } from '$lib/config/schema';

const byKey = (key: string) => configSchema.find((s) => s.key === key);

describe('*arr / Seerr external URL and admin-tools settings', () => {
    it.each([
        ['SONARR_EXTERNAL_URL', 'conn-sonarr'],
        ['RADARR_EXTERNAL_URL', 'conn-radarr'],
        ['PUBLIC_REQUESTURL', 'requests'],
    ])('%s is an editable URL setting in %s', (key, section) => {
        const setting = byKey(key);
        expect(setting?.type).toBe('url');
        expect(setting?.section).toBe(section);
        expect(setting?.defaultValue).toBe('');
        expect(setting?.uiHints?.envOnly).not.toBe(true);
        expect(setting?.envOnlyEnforced).not.toBe(true);
    });

    it('FEATURE_ARR_ADMIN_TOOLS is an admin toggle that is off by default', () => {
        const setting = byKey('FEATURE_ARR_ADMIN_TOOLS');
        expect(setting?.type).toBe('boolean');
        expect(setting?.defaultValue).toBe(false);
        expect(setting?.section).toBe('requests');
    });

    // SvelteKit serves every PUBLIC_* variable to anonymous visitors through
    // $env/dynamic/public, and the config service mirrors saved settings into
    // process.env. A PUBLIC_-prefixed admin URL would therefore leak.
    it.each(['SONARR_EXTERNAL_URL', 'RADARR_EXTERNAL_URL'])(
        '%s is server-only: not PUBLIC_-prefixed',
        (key) => {
            expect(key.startsWith('PUBLIC_')).toBe(false);
            expect(byKey(`PUBLIC_${key}`)).toBeUndefined();
        },
    );

    it('no *arr External URL setting is PUBLIC_-prefixed', () => {
        const leaky = configSchema
            .filter((s) => /^PUBLIC_(SONARR|RADARR)/.test(s.key))
            .map((s) => s.key);
        expect(leaky).toEqual([]);
    });

    describe.each(['SONARR_EXTERNAL_URL', 'RADARR_EXTERNAL_URL', 'PUBLIC_REQUESTURL'])(
        '%s save-time validation',
        (key) => {
            const setting = configSchema.find((s) => s.key === key)!;
            it.each([
                '',
                'https://seerr.example.com',
                'http://192.168.1.5:5055/',
                'https://h/p',
                '/requests',
            ])('accepts %j', (value) => {
                expect(validateSettingFormat(setting, value).valid).toBe(true);
            });
            it.each([
                '//evil.example',
                'javascript:alert(1)',
                'ftp://x.example',
                'https://user:pw@x.example',
                'https://x.example?a=1',
            ])('rejects %j', (value) => {
                expect(validateSettingFormat(setting, value).valid).toBe(false);
            });
        },
    );

    describe('wanted languages', () => {
        it.each([
            ['WANTED_AUDIO_LANGUAGES', 'original'],
            ['WANTED_SUBTITLE_LANGUAGES', ''],
        ])('%s is an array setting behind FEATURE_ARR_ADMIN_TOOLS, default %j', (key, def) => {
            const setting = byKey(key);
            expect(setting?.type).toBe('array');
            expect(setting?.section).toBe('requests');
            expect(setting?.dependsOn).toBe('FEATURE_ARR_ADMIN_TOOLS');
            expect(setting?.defaultValue).toBe(def);
            expect(setting?.uiHints?.envOnly).not.toBe(true);
            expect(setting?.envOnlyEnforced).not.toBe(true);
        });

        const audio = byKey('WANTED_AUDIO_LANGUAGES')!;
        const subtitles = byKey('WANTED_SUBTITLE_LANGUAGES')!;

        it('audio accepts codes, names and the original token', () => {
            expect(validateSettingValue(audio, 'original, de').valid).toBe(true);
            expect(validateSettingValue(audio, ['ger', 'English']).valid).toBe(true);
            expect(validateSettingValue(audio, '').valid).toBe(true);
        });

        it('subtitles reject the original token; both reject non-languages and long lists', () => {
            expect(validateSettingValue(subtitles, 'de, en').valid).toBe(true);
            expect(validateSettingValue(subtitles, 'original').valid).toBe(false);
            expect(validateSettingValue(audio, 'de, not a language').valid).toBe(false);
            expect(validateSettingValue(audio, 'de,en,fr,es,it,pt').valid).toBe(false);
            expect(validateSettingValue(audio, 'qq').valid).toBe(false);
            expect(validateSettingValue(audio, 'xx, de').valid).toBe(false);
            expect(validateSettingValue(audio, 'abc').valid).toBe(false);
        });

        it('counts the languages that would be stored, so spellings of one language do not hit the cap', () => {
            expect(validateSettingValue(audio, 'de, ger, deu, German, en, fr, es, it').valid).toBe(
                true,
            );
        });
    });
});

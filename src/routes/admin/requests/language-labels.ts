// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import * as m from '$lib/paraglide/messages.js';
import { getLocale } from '$lib/paraglide/runtime';
import { localizedLanguageName } from '$lib/shared/language-codes';
import type { ArrPendingRequest } from '$lib/schemas/admin-arr-requests';

/** A wish entry or profile language as text: `original`, `any` or a localised language name. */
export function languageLabel(code: string): string {
    if (code === 'original') return m.admin_requests_language_original();
    if (code === 'any') return m.admin_requests_language_any();
    return localizedLanguageName(code, getLocale()) || code.toUpperCase();
}

/** A profile in the approve options: its name, and the language it targets when known. */
export function profileLabel(p: {
    name: string;
    language?: string;
    dualLanguage?: boolean;
}): string {
    if (!p.language || (p.dualLanguage && p.language === 'any')) {
        // "HD German DL" already says it.
        return p.dualLanguage && !/(?<![a-z0-9])(?:dl|dual|multi)(?![a-z0-9])/i.test(p.name)
            ? `${p.name} · DL`
            : p.name;
    }
    const language = languageLabel(p.language);
    return `${p.name} · ${p.dualLanguage && p.language !== 'original' ? m.admin_requests_language_dual({ language }) : language}`;
}

/** The language line of a request row: its wish and who set it, or the server default. */
export function wishLine(
    language: ArrPendingRequest['language'],
    requestedBy: string,
): string | null {
    if (!language) return null;
    const audio = language.audio.map(languageLabel).join(', ');
    const subtitles = language.subtitles.map(languageLabel).join(', ');
    if (!language.custom) {
        return audio
            ? m.admin_requests_language_default_audio({ audio })
            : m.admin_requests_language_default();
    }
    const text =
        audio && subtitles
            ? m.admin_requests_language_wish_subtitles({ audio, subtitles })
            : audio
              ? m.admin_requests_language_wish({ audio })
              : m.admin_requests_language_wish_subtitles_only({ subtitles });
    const by =
        language.source === 'admin'
            ? m.admin_requests_language_by_admin()
            : language.source === 'requester'
              ? m.admin_requests_language_by_requester({
                    name: requestedBy || m.admin_requests_unknown_requester(),
                })
              : language.source === 'other'
                ? m.admin_requests_language_by_other()
                : '';
    return by ? `${text} (${by})` : text;
}

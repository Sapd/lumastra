// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The one check for an admin-set public base URL (Seerr / Sonarr / Radarr
 * External URL) before it is used as a link or a redirect target.
 *
 * Returns the URL trimmed, without a trailing slash, or '' for anything that is
 * not a plain absolute http(s) URL or a same-site root-relative path:
 * protocol-relative values (`//evil.example`), other schemes, embedded
 * credentials, backslashes, whitespace, a query or a fragment.
 *
 * Root-relative paths (`/requests`) stay valid: installs that serve Seerr under
 * a path of the same host (reverse proxy) set PUBLIC_REQUESTURL that way, and a
 * same-site path is no open-redirect target.
 */
export function safeHttpBase(value: unknown): string {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed || /[\s\\]/.test(trimmed)) return '';
    for (let i = 0; i < trimmed.length; i++) {
        if (trimmed.charCodeAt(i) <= 0x1f) return '';
    }
    if (trimmed.startsWith('/')) {
        if (trimmed.startsWith('//')) return '';
        if (trimmed.includes('?') || trimmed.includes('#')) return '';
        const path = trimmed.replace(/\/+$/, '');
        return path || '';
    }
    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        return '';
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (url.username || url.password || url.search || url.hash) return '';
    if (trimmed.includes('?') || trimmed.includes('#')) return '';
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

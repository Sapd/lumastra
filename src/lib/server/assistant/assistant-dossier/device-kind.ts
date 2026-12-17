// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Friendly device kinds from the raw device or client name a session carries
 * (often a full browser user agent). Used by the dossier PROFILE line and the
 * narrative input, so the model never reads "Mozilla/5.0 (Macintosh; Intel ...".
 *
 * @module server/assistant/assistant-dossier/device-kind
 */

const BROWSER =
    /mozilla|applewebkit|chrome|chromium|firefox|safari|edg\/|edge|opera|gecko|browser/i;

/** A friendly kind for a known client or platform, null when unknown. */
export function friendlyDeviceKind(raw: string): string | null {
    const s = raw.trim();
    if (!s) return null;
    const has = (re: RegExp): boolean => re.test(s);
    if (has(/lumastra/i)) {
        if (has(/tvos|apple ?tv/i)) return 'Lumastra tvOS app';
        if (has(/ios|iphone|ipad/i)) return 'Lumastra iOS app';
    }
    if (has(/jellyfin/i)) {
        if (has(/android ?tv|androidtv|shield|fire ?tv/i)) return 'Jellyfin Android TV';
        if (has(/android/i)) return 'Jellyfin Android';
        if (has(/ios|iphone|ipad/i)) return 'Jellyfin iOS';
    }
    if (has(/infuse/i)) return 'Infuse';
    if (has(/apple ?tv|tvos/i)) return 'Apple TV';
    if (BROWSER.test(s)) {
        if (has(/iphone/i)) return 'browser on iPhone';
        if (has(/ipad/i)) return 'browser on iPad';
        if (has(/android/i)) return 'browser on Android';
        if (has(/windows/i)) return 'browser on Windows';
        if (has(/macintosh|mac ?os/i)) return 'browser on Mac';
        if (has(/linux|x11/i)) return 'browser on Linux';
        return 'web browser';
    }
    if (has(/iphone/i)) return 'iPhone';
    if (has(/ipad/i)) return 'iPad';
    if (has(/android ?tv|androidtv/i)) return 'Android TV';
    if (has(/android/i)) return 'Android device';
    return null;
}

/** A raw user-agent-like string that must never be shown as a name. */
export const looksLikeUserAgent = (raw: string): boolean =>
    /mozilla\/|applewebkit|\bgecko\b|\bokhttp\b|\(.*;.*\)/i.test(raw);

/** The label the dossier shows: the friendly kind, else the name the user gave it, else a plain word. */
export function deviceLabel(raw: string): string {
    const kind = friendlyDeviceKind(raw);
    if (kind) return kind;
    return looksLikeUserAgent(raw) ? 'other device' : raw;
}

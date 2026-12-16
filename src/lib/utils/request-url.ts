// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { env } from '$env/dynamic/public';
import { safeHttpBase } from '$lib/shared/safe-http-base';

/**
 * The Seerr external (browser-facing) URL. The root layout serves the effective
 * server value as `requestUrl` (an environment variable overrides a value saved
 * in settings); the public env is only a fallback for pages rendered without
 * layout data. Either way only a plain http(s) URL counts, and it comes back
 * without a trailing slash.
 */
export function resolveRequestUrl(data: { requestUrl?: string } | null | undefined): string {
    return safeHttpBase(data?.requestUrl) || safeHttpBase(env.PUBLIC_REQUESTURL);
}

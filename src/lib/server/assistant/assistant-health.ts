// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Cached reachability check for the chat provider.
 *
 * The homepage box is shown only while the provider answers. The check is a
 * `GET …/models` request: no completion, no tokens. Its verdict is cached per
 * process for a minute and refreshed in the background, so a page load never
 * waits for the provider. Until the first probe has finished the verdict is
 * `unknown`, which callers treat like `down`.
 *
 * Requirement on the provider: it must serve `GET …/models` for the chat API
 * key. A provider that does not is reported as down for good; that is logged
 * once at warn level.
 *
 * @module server/assistant/assistant-health
 */

import { getAiConfig } from '$lib/server/config/domains/ai.js';
import { Logger } from '$lib/server/utils/logger';

const logger = Logger.for('AssistantHealth');

export type ProviderHealth = 'ok' | 'down' | 'unknown';

const HEALTH_TTL_MS = 60_000;
const PROBE_TIMEOUT_MS = 3_000;
const OPENAI_DEFAULT_BASE = 'https://api.openai.com/v1';
const ANTHROPIC_DEFAULT_BASE = 'https://api.anthropic.com';

let verdict: ProviderHealth = 'unknown';
let checkedAt = 0;
/** Has any probe ever succeeded in this process? */
let everOk = false;
let warnedNeverOk = false;
let probing: Promise<void> | null = null;

function trimSlash(url: string): string {
    return url.replace(/\/+$/, '');
}

/** One `GET …/models` request. False when no key is configured (no request is sent). */
export async function probeProvider(fetchImpl: typeof fetch = fetch): Promise<boolean> {
    const ai = getAiConfig();
    let url: string;
    let headers: Record<string, string>;
    if (ai.chatProvider === 'anthropic') {
        if (!ai.anthropicApiKey) return false;
        url = `${trimSlash(ai.anthropicBaseUrl || ANTHROPIC_DEFAULT_BASE)}/v1/models`;
        headers = { 'x-api-key': ai.anthropicApiKey, 'anthropic-version': '2023-06-01' };
    } else {
        if (!ai.openaiChatApiKey) return false;
        url = `${trimSlash(ai.openaiBaseUrl || OPENAI_DEFAULT_BASE)}/models`;
        headers = { Authorization: `Bearer ${ai.openaiChatApiKey}` };
    }
    try {
        const response = await fetchImpl(url, {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        // Free the socket; the body is not needed.
        await response.body?.cancel().catch(() => undefined);
        return response.ok;
    } catch (err) {
        logger.debug('Chat provider probe failed', {
            error: err instanceof Error ? err.name : String(err),
        });
        return false;
    }
}

/**
 * The last known verdict. Never waits: when the verdict is older than a
 * minute (or there is none) it starts ONE background probe and returns what it
 * has.
 */
export function getProviderHealth(
    now: number = Date.now(),
    fetchImpl: typeof fetch = fetch,
): ProviderHealth {
    if (!probing && (checkedAt === 0 || now - checkedAt >= HEALTH_TTL_MS)) {
        probing = probeProvider(fetchImpl)
            .then((ok) => {
                if (verdict !== (ok ? 'ok' : 'down')) {
                    logger.info('Chat provider health changed', { ok });
                }
                verdict = ok ? 'ok' : 'down';
                if (ok) {
                    everOk = true;
                } else if (!everOk && !warnedNeverOk) {
                    // Said once, at warn: an operator who turned the homepage
                    // box on and never sees it needs to find this line.
                    warnedNeverOk = true;
                    logger.warn(
                        'Chat provider health probe has not succeeded yet: GET {base URL}/models with the chat API key must answer 2xx. Until it does, the homepage assistant box stays hidden.',
                    );
                }
            })
            .catch(() => {
                verdict = 'down';
            })
            .finally(() => {
                checkedAt = Date.now();
                probing = null;
            });
    }
    return verdict;
}

/** Wait for a running probe (tests). */
export async function providerHealthSettled(): Promise<void> {
    await probing;
}

export function resetProviderHealthForTests(): void {
    verdict = 'unknown';
    checkedAt = 0;
    probing = null;
    everOk = false;
    warnedNeverOk = false;
}

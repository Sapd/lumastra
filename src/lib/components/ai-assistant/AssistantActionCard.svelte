<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  One assistant action the user decides about.

  - `pending_action`: the assistant proposed something (a request, playback
    on another device, a bulk edit). NOTHING has happened. The Confirm button
    here is the only thing that makes it happen.
  - `change`: a small edit that already happened, with an Undo.

  The sentence on the card is composed from structured data in the user's
  language; titles are rendered as text.
-->
<script lang="ts">
    import * as m from '$lib/paraglide/messages.js';
    import { goto } from '$app/navigation';
    import { resolve } from '$lib/paths';
    import { confirmAssistantAction, cancelAssistantAction } from '$lib/api/ai';
    import type {
        AssistantChangeBlock,
        AssistantPendingActionBlock,
    } from '$lib/schemas/assistant-ui.js';
    import { changeText, isSafeAssistantHref, pendingActionText } from './assistant-ui-text.js';

    interface Props {
        block: AssistantPendingActionBlock | AssistantChangeBlock;
    }
    let { block }: Props = $props();

    type Phase = 'open' | 'working' | 'done' | 'failed' | 'cancelled' | 'expired';
    let phase = $state<Phase>('open');
    let resultMessage = $state('');
    let now = $state(Date.now());

    const isPending = $derived(block.type === 'pending_action');
    const actionId = $derived(block.type === 'pending_action' ? block.id : block.undoActionId);
    const expiresAt = $derived(
        block.type === 'pending_action' ? block.expiresAt : (block.undoExpiresAt ?? 0),
    );
    const text = $derived(
        block.type === 'pending_action' ? pendingActionText(block) : changeText(block),
    );
    // A pending action can only be offered while it is still stored server-side.
    const titles = $derived(block.display.titles);
    const expired = $derived(phase === 'open' && expiresAt > 0 && now >= expiresAt);

    $effect(() => {
        if (phase !== 'open' || !actionId || expiresAt <= 0) return;
        const timer = setInterval(() => (now = Date.now()), 5_000);
        return () => clearInterval(timer);
    });

    async function confirm() {
        if (!actionId || phase !== 'open' || expired) return;
        phase = 'working';
        const { data, error } = await confirmAssistantAction(actionId);
        if (error || !data) {
            phase = 'failed';
            resultMessage = m.assistant_action_failed();
            return;
        }
        phase = data.ok ? 'done' : 'failed';
        // An Undo that worked needs no server sentence; everything else says
        // what the server reported (it names quota, device state and so on).
        resultMessage = !isPending && data.ok ? m.assistant_action_undone() : data.message;
        if (data.ok && data.effect?.type === 'navigate') {
            const href = data.effect.href;
            if (isSafeAssistantHref('navigate', href) || isSafeAssistantHref('play', href)) {
                void goto(resolve(href));
            }
        }
    }

    async function cancel() {
        if (!actionId || phase !== 'open') return;
        phase = 'cancelled';
        resultMessage = m.assistant_action_cancelled();
        await cancelAssistantAction(actionId);
    }
</script>

<div
    class="assistant-action rounded-xl border px-4 py-3 text-sm {isPending
        ? 'border-primary-500/60 bg-primary-500/10'
        : 'border-surface-600 bg-surface-800/70'}"
    data-testid="assistant-action-card"
    data-kind={block.kind}
    data-phase={expired ? 'expired' : phase}>
    {#if isPending}
        <p class="text-xs uppercase tracking-wide text-primary-300 mb-1">
            {m.assistant_action_needs_confirm()}
        </p>
    {/if}
    <p class="text-surface-50 break-words">{text}</p>
    {#if titles.length > 1}
        <!-- A bulk action says how many titles it covers, and every one of
             them can be read before confirming: "+15" is not informed consent. -->
        <details class="mt-1" data-testid="assistant-action-items">
            <summary class="cursor-pointer font-semibold text-surface-100">
                {m.assistant_action_item_count({ count: titles.length })}
            </summary>
            <ul class="mt-1 list-disc pl-5 text-surface-200 max-h-48 overflow-y-auto">
                {#each titles as title, titleIndex (titleIndex)}
                    <li class="break-words">{title}</li>
                {/each}
            </ul>
        </details>
    {/if}

    <div class="mt-2 flex flex-wrap items-center gap-2" aria-live="polite">
        {#if expired}
            <span class="text-surface-400">{m.assistant_action_expired()}</span>
        {:else if phase === 'open' && actionId}
            {#if isPending}
                <button type="button" class="btn btn-sm variant-filled-primary" onclick={confirm}>
                    {m.assistant_action_confirm()}
                </button>
                <button type="button" class="btn btn-sm variant-ghost-surface" onclick={cancel}>
                    {m.assistant_action_cancel()}
                </button>
            {:else}
                <button type="button" class="btn btn-sm variant-ghost-surface" onclick={confirm}>
                    {m.assistant_action_undo()}
                </button>
            {/if}
        {:else if phase === 'working'}
            <span class="text-surface-300">{m.assistant_action_working()}</span>
        {:else if phase !== 'open'}
            <span class={phase === 'failed' ? 'text-warning-400' : 'text-surface-300'}>
                {resultMessage}
            </span>
        {/if}
    </div>
</div>

<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  Offer shown when Original-quality playback keeps stalling (see
  stall-quality-advisor.ts). Switching applies to this session only.
  A polite live region, not a dialog: it must not take focus from the player
  while the viewer is watching. Its buttons are exempt from the player's
  keyboard shortcuts (mapKeyboardAction in video-input.ts).
-->
<script lang="ts">
    import { fade } from 'svelte/transition';
    import * as m from '$lib/paraglide/messages.js';
    import type { TranscodingProfile } from '$lib/types/playback';

    interface Props {
        profile: TranscodingProfile | null;
        onaccept?: () => void;
        ondismiss?: () => void;
    }

    let { profile, onaccept, ondismiss }: Props = $props();
</script>

{#if profile}
    <div
        class="stall-quality-offer"
        role="region"
        aria-live="polite"
        aria-labelledby="stall-quality-title"
        aria-describedby="stall-quality-body"
        data-testid="stall-quality-offer"
        transition:fade={{ duration: 200 }}>
        <div class="card">
            <p id="stall-quality-title" class="title">{m.player_stall_quality_title()}</p>
            <p id="stall-quality-body" class="body">{m.player_stall_quality_body()}</p>
            <div class="actions">
                <button
                    type="button"
                    class="accept"
                    data-testid="stall-quality-accept"
                    onclick={() => onaccept?.()}>
                    {m.player_stall_quality_switch({ label: profile.label })}
                </button>
                <button
                    type="button"
                    class="dismiss"
                    data-testid="stall-quality-dismiss"
                    onclick={() => ondismiss?.()}>
                    {m.player_stall_quality_dismiss()}
                </button>
            </div>
        </div>
    </div>
{/if}

<style>
    .stall-quality-offer {
        position: absolute;
        bottom: 7rem;
        left: 50%;
        transform: translateX(-50%);
        z-index: 60;
        width: min(26rem, calc(100% - 2rem));
        pointer-events: none;
    }

    .card {
        padding: 1rem 1.25rem;
        background: rgba(0, 0, 0, 0.85);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 1rem;
        backdrop-filter: blur(12px);
        pointer-events: auto;
        color: white;
    }

    .title {
        margin: 0 0 0.25rem;
        font-size: 0.95rem;
        font-weight: 600;
    }

    .body {
        margin: 0 0 0.875rem;
        font-size: 0.85rem;
        line-height: 1.45;
        color: rgba(255, 255, 255, 0.8);
    }

    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
    }

    .accept,
    .dismiss {
        min-height: 44px;
        padding: 0.55rem 1rem;
        border-radius: 0.5rem;
        font-size: 0.85rem;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.2s;
    }

    .accept {
        background: rgb(var(--color-primary-500-rgb));
        border: none;
        color: white;
    }

    .accept:hover {
        background: rgb(var(--color-primary-600-rgb, var(--color-primary-500-rgb)));
    }

    .dismiss {
        background: rgba(255, 255, 255, 0.1);
        border: 1px solid rgba(255, 255, 255, 0.2);
        color: rgba(255, 255, 255, 0.85);
    }

    .dismiss:hover {
        background: rgba(255, 255, 255, 0.2);
    }

    @media (max-width: 640px) {
        .stall-quality-offer {
            bottom: 6rem;
        }
    }
</style>

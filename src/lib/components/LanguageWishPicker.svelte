<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<script lang="ts">
    /**
     * LanguageWishPicker - the audio language (one choice) and the subtitle
     * languages (any number) a title should have. Shared by the request modal
     * and the admin tools of the title modal. Presentational: the parent owns
     * the values and the saving.
     */
    import * as m from '$lib/paraglide/messages';
    import { getLocale } from '$lib/paraglide/runtime.js';
    import { localizedLanguageName } from '$lib/shared/language-codes.js';
    import { ORIGINAL_LANGUAGE } from '$lib/shared/wanted-languages.js';

    interface Props {
        /** Choices from the server: audio may hold `original`. */
        options: { audio: string[]; subtitles: string[] };
        /** Selected audio code, or '' for "server default" (nothing pinned). */
        audio: string;
        subtitles: string[];
        idPrefix?: string;
        disabled?: boolean;
        /** A wish for this title is already set and the viewer may not change it: read-only, with a note. */
        locked?: boolean;
        onchange: (value: { audio: string; subtitles: string[] }) => void;
    }

    let {
        options,
        audio,
        subtitles,
        idPrefix = 'lang-wish',
        disabled = false,
        locked = false,
        onchange,
    }: Props = $props();

    function label(code: string): string {
        if (code === ORIGINAL_LANGUAGE) return m.request_language_original();
        return localizedLanguageName(code, getLocale()) || code.toUpperCase();
    }

    // A stored value the server no longer offers stays visible, so it is never dropped silently.
    let audioChoices = $derived(
        audio && !options.audio.includes(audio) ? [...options.audio, audio] : options.audio,
    );
    let subtitleChoices = $derived([
        ...options.subtitles,
        ...subtitles.filter((code) => !options.subtitles.includes(code)),
    ]);

    function toggleSubtitle(code: string, checked: boolean) {
        const next = checked
            ? [...subtitles.filter((c) => c !== code), code]
            : subtitles.filter((c) => c !== code);
        onchange({ audio, subtitles: next });
    }
</script>

<div class="space-y-3" data-testid="language-wish-picker">
    <div>
        <label class="block text-sm text-surface-300 mb-1" for="{idPrefix}-audio">
            {m.request_language_audio()}
        </label>
        <select
            id="{idPrefix}-audio"
            class="select select-sm w-full"
            disabled={disabled || locked}
            value={audio}
            onchange={(e) => onchange({ audio: e.currentTarget.value, subtitles })}>
            <option value="">{m.request_language_default()}</option>
            {#each audioChoices as code (code)}
                <option value={code}>{label(code)}</option>
            {/each}
        </select>
    </div>
    {#if locked}
        <p class="text-sm text-surface-400" data-testid="language-wish-locked">
            {m.request_language_locked()}
        </p>
    {/if}
    {#if subtitleChoices.length > 0}
        <fieldset>
            <legend class="block text-sm text-surface-300 mb-1">
                {m.request_language_subtitles()}
            </legend>
            <div class="flex flex-wrap gap-x-4 gap-y-1">
                {#each subtitleChoices as code (code)}
                    <label class="flex items-center gap-2 text-sm text-surface-200">
                        <input
                            type="checkbox"
                            class="checkbox"
                            disabled={disabled || locked}
                            checked={subtitles.includes(code)}
                            onchange={(e) => toggleSubtitle(code, e.currentTarget.checked)} />
                        {label(code)}
                    </label>
                {/each}
            </div>
        </fieldset>
    {/if}
</div>

<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  Renders what the assistant put on screen next to its text: card groups,
  actions to confirm or undo, a play or page button, and follow-up chips.

  Everything here comes from the server as structured, validated blocks
  (`AssistantUiBlockSchema`); the model's own text never reaches this
  component. Links are checked again before they are followed.
-->
<script lang="ts">
    import * as m from '$lib/paraglide/messages.js';
    import { resolve } from '$lib/paths';
    import type { AssistantUiBlock } from '$lib/schemas/assistant-ui.js';
    import type { RecommendedMovie } from '$lib/types/assistant';
    import AssistantActionCard from './AssistantActionCard.svelte';
    import AssistantEpisodeCard from './AssistantEpisodeCard.svelte';
    import AssistantGuideCard from './AssistantGuideCard.svelte';
    import AssistantRecommendationCard from './AssistantRecommendationCard.svelte';
    import AssistantReleasesList from './AssistantReleasesList.svelte';
    import type { AssistantDialogId } from '$lib/schemas/assistant-ui.js';
    import {
        assistantDialogHref,
        dialogButtonLabel,
        isSafeAssistantDialog,
        isSafeAssistantHref,
        pageButtonLabel,
    } from './assistant-ui-text.js';

    interface Props {
        blocks: readonly AssistantUiBlock[];
        /** Card groups are shown here; pass false where a rail already shows them. */
        showCards?: boolean;
        /**
         * 'rail' (default): the full cards with their action button. 'tile':
         * compact poster tiles in a narrow rail, details on hover/focus (the
         * homepage box, where the cards sit under the text being read).
         */
        cardVariant?: 'rail' | 'tile';
        hasRequestPermission?: boolean;
        /** Whether follow-up chips can be clicked (not while an answer is streaming). */
        interactive?: boolean;
        onfollowup?: (text: string) => void;
        onplay?: (detail: { movie: RecommendedMovie }) => void;
        onrequest?: (detail: { movie: RecommendedMovie }) => void;
        onmovieclick?: (detail: { movie: RecommendedMovie }) => void;
        /**
         * An "open this dialog" button was clicked. Without a handler the button
         * is a plain link to the page that opens the dialog.
         */
        onopendialog?: (dialog: AssistantDialogId) => void;
        /** A page button was clicked; the link still navigates. The box closes itself here. */
        onnavigate?: (href: string) => void;
    }
    let {
        blocks,
        showCards = true,
        cardVariant = 'rail',
        hasRequestPermission = true,
        interactive = true,
        onfollowup,
        onplay,
        onrequest,
        onmovieclick,
        onopendialog,
        onnavigate,
    }: Props = $props();

    type ContinueInfo = NonNullable<
        Extract<AssistantUiBlock, { type: 'client_action'; action: 'play' }>['continue']
    >;

    /** "▶ Continue S1 E4 · Two Lanterns", with "· 12 min left" when resuming. */
    function continueLabel(info: ContinueInfo): string {
        const what = [info.code, info.episodeTitle].filter(Boolean).join(' · ');
        const label = what ? m.assistant_continue_episode({ what }) : m.assistant_continue_plain();
        return info.minutesLeft
            ? m.assistant_continue_left({ label, minutes: info.minutesLeft })
            : label;
    }

    /**
     * The card-shaped item the host's Play handler takes: the series' id, and
     * the episode's player link, which the handler follows.
     */
    function continueMovie(
        block: Extract<AssistantUiBlock, { type: 'client_action'; action: 'play' }>,
    ): RecommendedMovie {
        return {
            externalIds: { internal: block.continue?.seriesId ?? '' },
            title: block.title,
            mediaType: 'series',
            overview: '',
            genres: [],
            isAvailable: true,
            canRequest: false,
            actionUrl: block.href,
            actionType: 'watch',
        };
    }

    /** A card that stands for one playable episode (shown as an episode card). */
    const isEpisodeCard = (movie: RecommendedMovie): boolean =>
        Boolean(movie.episode) && movie.actionType === 'watch';

    const notEpisodeCard = (movie: RecommendedMovie): boolean => !isEpisodeCard(movie);

    /** Episodes the cards on screen already play: their Continue button would repeat it. */
    const shownEpisodeHrefs = $derived(
        new Set(
            showCards
                ? blocks.flatMap((block) =>
                      block.type === 'cards'
                          ? block.items.filter(isEpisodeCard).map((m) => `/watch/${m.episode!.id}`)
                          : [],
                  )
                : [],
        ),
    );

    const cardKey = (movie: RecommendedMovie, index: number): string =>
        `${movie.externalIds?.internal ?? movie.title}-${movie.mediaType}-${index}`;
</script>

{#each blocks as block, blockIndex (blockIndex)}
    {#if block.type === 'cards'}
        {#if showCards && block.items.length > 0}
            <section class="assistant-cards" data-testid="assistant-card-group">
                {#if block.title}
                    <h3 class="text-sm font-semibold text-surface-200 mb-2">{block.title}</h3>
                {/if}
                {#if block.items.some(isEpisodeCard)}
                    {@const episodes = block.items.filter(isEpisodeCard)}
                    <div
                        class={episodes.length === 1 ? 'episode-single' : 'episode-list'}
                        data-testid="assistant-episode-group">
                        {#each episodes as movie, movieIndex (cardKey(movie, movieIndex))}
                            <AssistantEpisodeCard
                                {movie}
                                compact={episodes.length > 1}
                                {onplay}
                                onopen={onmovieclick} />
                        {/each}
                    </div>
                {/if}
                {#if block.items.some(notEpisodeCard) && cardVariant === 'tile'}
                    <div class="tile-rail" data-testid="assistant-tile-rail">
                        {#each block.items.filter(notEpisodeCard) as movie, movieIndex (cardKey(movie, movieIndex))}
                            <div class="tile-slot">
                                <AssistantRecommendationCard
                                    {movie}
                                    variant="tile"
                                    {hasRequestPermission}
                                    {onplay}
                                    {onrequest}
                                    onclick={onmovieclick} />
                            </div>
                        {/each}
                    </div>
                {:else if block.items.some(notEpisodeCard)}
                    <div
                        class={block.layout === 'list'
                            ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2'
                            : 'flex gap-2 overflow-x-auto pb-2'}>
                        {#each block.items.filter(notEpisodeCard) as movie, movieIndex (cardKey(movie, movieIndex))}
                            <AssistantRecommendationCard
                                {movie}
                                {hasRequestPermission}
                                {onplay}
                                {onrequest}
                                onclick={onmovieclick} />
                        {/each}
                    </div>
                {/if}
            </section>
        {/if}
    {:else if block.type === 'guide'}
        {#if block.items.length > 0}
            <section class="flex flex-col gap-2" data-testid="assistant-guide-group">
                {#each block.items as item, itemIndex (`${item.start}-${item.title}-${itemIndex}`)}
                    <AssistantGuideCard {item} />
                {/each}
            </section>
        {/if}
    {:else if block.type === 'releases'}
        {#if block.items.length > 0}
            <AssistantReleasesList items={block.items} />
        {/if}
    {:else if block.type === 'pending_action' || block.type === 'change'}
        <AssistantActionCard {block} />
    {:else if block.type === 'client_action' && block.action === 'open_dialog'}
        {#if isSafeAssistantDialog(block.dialog)}
            {@const dialog = block.dialog}
            {#if onopendialog}
                <button
                    type="button"
                    class="btn btn-sm variant-filled-primary w-fit"
                    data-testid="assistant-open-dialog"
                    onclick={() => onopendialog?.(dialog)}>
                    {dialogButtonLabel(dialog)}
                </button>
            {:else}
                <a
                    href={resolve(assistantDialogHref(dialog))}
                    class="btn btn-sm variant-filled-primary w-fit"
                    data-testid="assistant-open-dialog">
                    {dialogButtonLabel(dialog)}
                </a>
            {/if}
        {/if}
    {:else if block.type === 'client_action'}
        {#if isSafeAssistantHref(block.action, block.href) && !(block.action === 'play' && shownEpisodeHrefs.has(block.href))}
            {#if block.action === 'play' && block.continue}
                {@const resume = block.continue}
                {#if onplay}
                    <button
                        type="button"
                        class="btn btn-sm variant-filled-primary w-fit"
                        data-testid="assistant-continue"
                        onclick={() => onplay?.({ movie: continueMovie(block) })}>
                        {continueLabel(resume)}
                    </button>
                {:else}
                    <a
                        href={resolve(block.href)}
                        class="btn btn-sm variant-filled-primary w-fit"
                        data-testid="assistant-continue">
                        {continueLabel(resume)}
                    </a>
                {/if}
            {:else}
                <a
                    href={resolve(block.href)}
                    class="btn btn-sm variant-filled-primary w-fit"
                    data-testid="assistant-client-action"
                    onclick={() => onnavigate?.(block.href)}>
                    {block.action === 'play'
                        ? m.assistant_play_title({ title: block.title })
                        : pageButtonLabel(block.href)}
                </a>
            {/if}
        {/if}
    {:else if block.type === 'followups'}
        <div
            class="flex flex-wrap gap-2"
            role="group"
            aria-label={m.assistant_followups_label()}
            data-testid="assistant-followups">
            {#each block.chips as chip (chip)}
                <button
                    type="button"
                    class="btn btn-sm variant-ghost-surface rounded-full"
                    disabled={!interactive}
                    onclick={() => onfollowup?.(chip)}>
                    {chip}
                </button>
            {/each}
        </div>
    {/if}
{/each}

<style>
    /* Narrow posters in one scrolling row; each slot has a fixed width and the
       tile a fixed 2:3 poster, so loading images never change the height. */
    .tile-rail {
        --tile-width: 7.25rem;
        display: flex;
        gap: 0.625rem;
        overflow-x: auto;
        padding-bottom: 0.375rem;
        scroll-snap-type: x proximity;
        scrollbar-width: thin;
    }

    .episode-single {
        margin-bottom: 0.625rem;
    }

    .episode-list {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin-bottom: 0.625rem;
    }

    .tile-slot {
        flex: none;
        width: var(--tile-width);
        scroll-snap-align: start;
    }

    /* Where the modal has room (640px up; a phone keeps the single row, its
       height is short) every card shows in a wrapping grid, no sideways
       scrolling. The cards are 2:3 whatever has loaded, and the grid sits
       under the text, so it never moves the line being read. */
    @media (min-width: 640px) {
        .tile-rail {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(var(--tile-width), 1fr));
            overflow: visible;
            padding-bottom: 0;
            scroll-snap-type: none;
        }

        .tile-slot {
            width: auto;
        }
    }

    @media (min-width: 1440px) {
        .tile-rail {
            --tile-width: 8.5rem;
            gap: 0.75rem;
        }
    }

    @media (min-width: 1920px) {
        .tile-rail {
            --tile-width: 10rem;
            gap: 0.875rem;
        }
    }
</style>

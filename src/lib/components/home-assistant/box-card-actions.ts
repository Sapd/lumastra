// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a click on a card of an answer does: play the title (or the episode
 * the card links to), request it, or open its details. The box hands in what
 * it knows (closing the modal, the page data, the permissions).
 */

import type { RecommendedMovie } from '$lib/types/assistant';
import { navigateToWatch } from '$lib/stores/watch-navigation';
import { buildMediaKey } from '$lib/utils/media-id-helpers';
import { openMediaModal, handleRequestAction } from '$lib/utils/modal-utils';
import { resolveRequestUrl } from '$lib/utils/request-url';
import { isSafeAssistantHref } from '$lib/components/ai-assistant/assistant-ui-text.js';

export interface CardActionContext {
    closePanel(): void;
    pageData(): Parameters<typeof resolveRequestUrl>[0];
    requestsEnabled(): boolean;
    hasRequestPermission(): boolean;
}

type CardDetail = { movie: RecommendedMovie };

export function createCardActions(context: CardActionContext): {
    play: (detail: CardDetail) => void;
    request: (detail: CardDetail) => void;
    open: (detail: CardDetail) => void;
} {
    return {
        play(detail) {
            const id = detail.movie.externalIds?.internal; // eslint-disable-line callback-safety/no-direct-external-id-access -- moved unchanged from HomeAssistantBox
            if (!id) return;
            context.closePanel();
            // An episode card plays THAT episode: its link is the player for the
            // episode id, while the card's ids are those of the series.
            const href = detail.movie.actionUrl;
            if (href && isSafeAssistantHref('play', href)) {
                const target = decodeURIComponent(href.slice('/watch/'.length));
                if (target !== id) {
                    void navigateToWatch(target);
                    return;
                }
            }
            void navigateToWatch(
                buildMediaKey(detail.movie.externalIds, detail.movie.mediaType) ?? id,
            );
        },

        request(detail) {
            const movie = detail.movie;
            handleRequestAction(
                {
                    externalIds: movie.externalIds,
                    mediaType: movie.mediaType,
                    title: movie.title,
                    posterPath: '',
                    year: movie.releaseDate?.substring(0, 4) || '',
                },
                context.requestsEnabled(),
                resolveRequestUrl(context.pageData()),
                context.hasRequestPermission(),
            );
        },

        open(detail) {
            const movie = detail.movie;
            openMediaModal(
                {
                    externalIds: movie.externalIds,
                    mediaType: movie.mediaType,
                    title: movie.title,
                    overview: movie.overview || '',
                    rating: movie.imdbRating || 0,
                    isAvailable: movie.isAvailable,
                    genres: movie.genres || [],
                    criticRating: movie.rtRating,
                },
                '',
            );
        },
    };
}

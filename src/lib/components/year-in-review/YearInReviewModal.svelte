<!--
  SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
  SPDX-License-Identifier: AGPL-3.0-only
-->

<!--
  Year in review ("Wrapped") cards. Opened through the modal store, so a click
  outside or Escape closes it (the caller decides what closing means); the
  explicit "Don't show again" button calls `onDismiss`. Full screen in the
  modal container's page mode (phones, tablets, short windows), a floating
  story card on desktop.

  Each card has its own layout and colours: a count-up on the intro, a hero
  poster for the top show, a winding path with arrows for the journey, a torn
  calendar page and a fanned deck for the binge day, stamped posters and
  stalled progress bars for finished and dropped series, fanned posters for
  movies, posters orbiting a spotlight for the favourite actor, rising bars and
  a timeline for the decades, bubbles for genres, a 24-hour clock for the
  rhythm and a poster wall at the end. A card without data is left out. Animations are off under prefers-reduced-motion.
-->
<script lang="ts">
    import { modals } from '$lib/stores/modal.store';
    import { Icon, XMark, ChevronLeft, ChevronRight, ChevronDown } from 'svelte-hero-icons';
    import { tick } from 'svelte';
    import * as m from '$lib/paraglide/messages';
    import { getLocale } from '$lib/paraglide/runtime';
    import { getCatalogImageUrl, getCatalogPosterSrcSet } from '$lib/utils/image-utils';
    import { resolve } from '$lib/paths';
    import { getGenreNames } from '$lib/constants/genres';
    import type { YearInReview, YearInReviewTitle } from '$lib/schemas/year-in-review';

    interface Props {
        review: YearInReview;
        appName: string;
        /** Show the "Don't show again" button (hidden once the year is dismissed). */
        canDismiss: boolean;
        /** Saves "Don't show again"; resolve false to keep the popup open. */
        onDismiss?: () => Promise<boolean> | boolean;
        modalId?: string;
    }

    let { review, appName, canDismiss, onDismiss }: Props = $props();

    type Slide =
        | 'intro'
        | 'shows'
        | 'journey'
        | 'binge'
        | 'finished'
        | 'movies'
        | 'people'
        | 'decades'
        | 'genres'
        | 'rhythm'
        | 'outro';

    let slides = $derived.by<Slide[]>(() => {
        const list: Slide[] = ['intro'];
        if (review.topShows.length > 0) list.push('shows');
        if (review.journey.length >= 2) list.push('journey');
        if (review.bingeRecord) list.push('binge');
        if (review.finishedShows || review.abandonedShows.length > 0) list.push('finished');
        if (review.topMovies.length > 0) list.push('movies');
        if (review.favoriteActor || review.favoriteDirector) list.push('people');
        if (review.decades) list.push('decades');
        if (review.topGenres.length > 0) list.push('genres');
        if (review.peakWeekday !== undefined || review.longestStreakDays > 1) list.push('rhythm');
        list.push('outro');
        return list;
    });

    let index = $state(0);
    let current = $derived(slides[Math.min(index, slides.length - 1)]);
    let dismissing = $state(false);

    const locale = $derived(getLocale());

    function hours(ms: number): string {
        const h = ms / 3_600_000;
        return h.toLocaleString(locale, { maximumFractionDigits: h < 10 ? 1 : 0 });
    }

    /** The user's language for TMDB's genres; the server's name for TV-only ones. */
    function genreLabel(genre: { name: string; genreId?: number }): string {
        return (
            (genre.genreId != null ? getGenreNames([genre.genreId])[0] : undefined) ?? genre.name
        );
    }

    function num(n: number): string {
        return n.toLocaleString(locale);
    }

    // No plural rules in the messages: pick the singular in code.
    function moviesCount(n: number): string {
        return n === 1
            ? m.year_in_review_movies_count_one()
            : m.year_in_review_movies_count({ count: num(n) });
    }

    function episodesCount(n: number): string {
        return n === 1
            ? m.year_in_review_episodes_count_one()
            : m.year_in_review_episodes_count({ count: num(n) });
    }

    function monthName(month: number): string {
        return new Intl.DateTimeFormat(locale, { month: 'short' }).format(
            new Date(2024, month - 1, 1),
        );
    }

    function monthRange(from: number, to: number): string {
        return from === to ? monthName(from) : `${monthName(from)} – ${monthName(to)}`;
    }

    function weekdayName(day: number): string {
        // 2024-01-07 was a Sunday, so day 0..6 maps onto Sunday..Saturday.
        return new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(
            new Date(2024, 0, 7 + day),
        );
    }

    function hourLabel(hour: number): string {
        return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(
            new Date(2024, 0, 1, hour, 0),
        );
    }

    function next(): void {
        if (index < slides.length - 1) index += 1;
    }

    // ── Scrolling ───────────────────────────────────────────────────────
    // A card taller than the screen (a long journey, the shows on a small
    // phone) scrolls on its own. While there is more below, the forward button
    // turns into a down arrow that scrolls a screenful, and a fade at the bottom
    // edge hints at it; once at the bottom it is the "next card" arrow again.
    // Swipes and the arrow keys always change cards directly.
    let cardsEl = $state<HTMLDivElement>();
    let moreBelow = $state(false);

    function measure(): void {
        const el = cardsEl;
        if (!el) return;
        moreBelow = el.scrollHeight - el.scrollTop - el.clientHeight > 8;
    }

    $effect(() => {
        const el = cardsEl;
        void current;
        if (!el) return;
        el.scrollTop = 0;
        let observer: ResizeObserver | undefined;
        void tick().then(() => {
            measure();
            // Content grows as posters load and cards animate in.
            if (typeof ResizeObserver === 'undefined') return;
            observer = new ResizeObserver(measure);
            observer.observe(el);
            if (el.firstElementChild) observer.observe(el.firstElementChild);
        });
        return () => observer?.disconnect();
    });

    function forward(): void {
        const el = cardsEl;
        if (moreBelow && el) {
            el.scrollBy({
                top: Math.round(el.clientHeight * 0.75),
                behavior: reducedMotion ? 'auto' : 'smooth',
            });
            return;
        }
        next();
    }

    function previous(): void {
        if (index > 0) index -= 1;
    }

    function close(): void {
        void modals.close();
    }

    async function dismiss(): Promise<void> {
        if (dismissing) return;
        dismissing = true;
        let saved: boolean;
        try {
            saved = (await onDismiss?.()) ?? true;
        } catch {
            saved = false;
        } finally {
            dismissing = false;
        }
        if (saved) void modals.close();
    }

    // Capture phase: the modal host stops every key but Escape and Tab inside
    // the dialog (focus sits there), so a bubbling window listener never runs.
    $effect(() => {
        window.addEventListener('keydown', onKeydown, { capture: true });
        return () => window.removeEventListener('keydown', onKeydown, { capture: true });
    });

    function onKeydown(event: KeyboardEvent): void {
        if (event.key === 'ArrowRight') {
            event.preventDefault();
            next();
        } else if (event.key === 'ArrowLeft') {
            event.preventDefault();
            previous();
        }
    }

    // Swipe: a mostly horizontal drag of 40 px or more changes the card.
    let touchStart: { x: number; y: number } | null = null;
    function onPointerDown(event: PointerEvent): void {
        touchStart = { x: event.clientX, y: event.clientY };
    }
    function onPointerUp(event: PointerEvent): void {
        if (!touchStart) return;
        const dx = event.clientX - touchStart.x;
        const dy = event.clientY - touchStart.y;
        touchStart = null;
        if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
        if (dx < 0) next();
        else previous();
    }

    function posterSrc(t: YearInReviewTitle): string {
        return getCatalogImageUrl(t.id, 'poster', { size: 'medium' });
    }

    const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

    // ── Intro: the hours count up ───────────────────────────────────────
    let shownHoursMs = $state(0);
    $effect(() => {
        if (current !== 'intro') return;
        const target = review.watchTimeMs;
        if (reducedMotion) {
            shownHoursMs = target;
            return;
        }
        const start = performance.now();
        const duration = 1400;
        let frame = 0;
        const tick = (now: number): void => {
            const t = Math.min(1, (now - start) / duration);
            shownHoursMs = target * (1 - Math.pow(1 - t, 3));
            if (t < 1) frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    });

    // ── Journey: a winding path, posters alternating sides ──────────────
    const ROW = 108;
    const POSTER_W = 48;
    const POSTER_H = 72;
    let journeyWidth = $state(320);

    let journeyNodes = $derived(
        review.journey.map((step, i) => ({
            step,
            left: i % 2 === 0,
            x: (i % 2 === 0 ? 0.38 : 0.62) * journeyWidth,
            y: i * ROW + ROW / 2,
        })),
    );

    let journeyPaths = $derived(
        journeyNodes.slice(1).map((to, i) => {
            const from = journeyNodes[i];
            const y0 = from.y + POSTER_H / 2 + 4;
            const y1 = to.y - POSTER_H / 2 - 9;
            return `M ${from.x} ${y0} C ${from.x} ${y0 + 30}, ${to.x} ${y1 - 30}, ${to.x} ${y1}`;
        }),
    );

    /** The step (not the title: one title can lead two stretches) that gets the star. */
    let journeyTopIndex = $derived.by(() => {
        let best = -1;
        review.journey.forEach((s, i) => {
            if (best < 0 || s.title.watchTimeMs > review.journey[best].title.watchTimeMs) best = i;
        });
        return best;
    });

    /** Room for a label beside a poster; the layout is symmetric, so one width fits both sides. */
    let journeyLabelWidth = $derived(Math.max(60, 0.38 * journeyWidth - POSTER_W / 2 - 16));

    // ── Binge: a tear-off calendar page and a fanned deck of episodes ───
    let bingeDay = $derived.by(() => {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(review.bingeRecord?.date ?? '');
        if (!match) return null;
        const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
        return {
            month: new Intl.DateTimeFormat(locale, { month: 'long' }).format(date),
            day: date.getDate(),
            weekday: new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(date),
            full: new Intl.DateTimeFormat(locale, { dateStyle: 'full' }).format(date),
        };
    });

    /** One card per episode, capped so the fan stays readable. */
    let bingeDeck = $derived(
        Array.from({ length: Math.min(review.bingeRecord?.episodes ?? 0, 9) }, (_, i) => i),
    );

    function deckStyle(i: number, count: number): string {
        const spread = count > 1 ? i / (count - 1) - 0.5 : 0;
        return `--r: ${(spread * 44).toFixed(1)}deg; --x: ${(spread * 70).toFixed(1)}px; --d: ${
            200 + i * 70
        }ms; z-index: ${i + 1}`;
    }

    // ── People: posters orbiting a spotlight ────────────────────────────
    const ORBIT_ANGLES = [-140, -40, 40, 140];

    function initials(name: string): string {
        return name
            .split(/\s+/)
            .filter(Boolean)
            .map((w) => w[0])
            .slice(0, 2)
            .join('')
            .toUpperCase();
    }

    // ── Decades: bars and a timeline ────────────────────────────────────
    function decadeLabel(decade: number): string {
        return m.year_in_review_decade({ decade: String(decade) });
    }

    function decadeShort(decade: number): string {
        return m.year_in_review_decade_short({ yy: String(decade % 100).padStart(2, '0') });
    }

    let decadeMax = $derived(
        Math.max(1, ...(review.decades?.shares.map((s) => s.percentage) ?? [1])),
    );

    // ── Genres: bubbles sized by share ──────────────────────────────────
    const BUBBLE_SLOTS = ['left: 0; top: 8%', 'right: 0; top: 0', 'left: 30%; top: 52%'];
    const BUBBLE_COLORS = [
        'linear-gradient(135deg, #f472b6, #a855f7)',
        'linear-gradient(135deg, #38bdf8, #6366f1)',
        'linear-gradient(135deg, #facc15, #f97316)',
    ];

    function bubbleSize(percentage: number): number {
        return Math.round(Math.min(190, 72 + Math.max(0, percentage) * 3.2));
    }

    // ── Rhythm: a 24-hour clock, midnight at the top ────────────────────
    const CLOCK = 100;
    const CLOCK_R = 72;
    const HOURS_OF_DAY = Array.from({ length: 24 }, (_, h) => h);

    function polar(hour: number, r: number): { x: number; y: number } {
        const a = (hour / 24) * Math.PI * 2 - Math.PI / 2;
        return { x: CLOCK + r * Math.cos(a), y: CLOCK + r * Math.sin(a) };
    }

    function parseHour(hhmm: string): number | null {
        const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
        if (!match) return null;
        return Number(match[1]) + Number(match[2]) / 60;
    }

    let windowArc = $derived.by(() => {
        if (!review.typicalWindow) return null;
        const start = parseHour(review.typicalWindow.start);
        let end = parseHour(review.typicalWindow.end);
        if (start === null || end === null) return null;
        if (end < start) end += 24;
        if (end - start < 0.25) end = start + 0.25;
        const a = polar(start, CLOCK_R);
        const b = polar(end, CLOCK_R);
        const large = end - start > 12 ? 1 : 0;
        return `M ${a.x} ${a.y} A ${CLOCK_R} ${CLOCK_R} 0 ${large} 1 ${b.x} ${b.y}`;
    });

    let peakDot = $derived(
        review.peakHour !== undefined ? polar(review.peakHour + 0.5, CLOCK_R) : null,
    );

    // ── Outro: a wall of the year's posters ─────────────────────────────
    let collage = $derived.by(() => {
        const out: YearInReviewTitle[] = [];
        for (const t of [
            ...review.topShows,
            ...review.topMovies,
            ...review.journey.map((s) => s.title),
            ...(review.finishedShows?.titles ?? []),
            ...(review.favoriteActor?.titles ?? []),
        ]) {
            if (!out.some((o) => o.id === t.id)) out.push(t);
        }
        if (out.length === 0) return [];
        // Fill a 4×4 wall by repeating what there is.
        return Array.from({ length: 16 }, (_, i) => out[i % out.length]);
    });
</script>

<div
    class="yir"
    class:still={reducedMotion}
    data-slide={current}
    data-testid="year-in-review"
    onpointerdown={onPointerDown}
    onpointerup={onPointerUp}
    role="presentation">
    <!-- Moving colour fields behind every card -->
    <div class="orbs" aria-hidden="true">
        <span class="orb orb-a"></span>
        <span class="orb orb-b"></span>
        <span class="orb orb-c"></span>
        <span class="grain"></span>
    </div>

    <!-- Progress -->
    <div class="relative z-10 flex gap-1 px-4 pt-4" aria-hidden="true">
        {#each slides as slide, i (slide)}
            <span class="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
                <span
                    class="block h-full rounded-full bg-white transition-[width] duration-500 ease-out"
                    style="width: {i <= index ? 100 : 0}%"></span>
            </span>
        {/each}
    </div>

    <!-- Header -->
    <div class="relative z-10 flex items-center justify-between px-4 pt-3">
        <h2 class="text-xs font-bold uppercase tracking-[0.2em] text-white/80">
            {m.year_in_review_title({ year: review.year, appName })}
        </h2>
        <button
            type="button"
            class="rounded-full p-2 text-white/80 hover:bg-white/10 hover:text-white"
            aria-label={m.year_in_review_close()}
            onclick={close}>
            <Icon src={XMark} class="h-6 w-6" aria-hidden="true" />
        </button>
    </div>

    <!-- Card -->
    <p class="sr-only" aria-live="polite">
        {m.year_in_review_card_position({ current: index + 1, total: slides.length })}
    </p>
    <div class="relative z-10 min-h-0 flex-1">
        <div
            class="cards h-full overflow-y-auto overflow-x-hidden"
            bind:this={cardsEl}
            onscroll={measure}>
            <!-- One phone-width column on wide screens; the colours stay full-screen. -->
            <div class="mx-auto h-full w-full max-w-2xl">
                {#key current}
                    {#if current === 'intro'}
                        <div
                            class="relative flex h-full flex-col justify-center gap-5 overflow-hidden px-6 py-4">
                            <span class="giant-year" aria-hidden="true">{review.year}</span>
                            <p class="rise kicker" style="--d: 0ms">{review.year}</p>
                            <p class="rise hero-number" style="--d: 120ms">
                                {m.year_in_review_intro_hours({ hours: hours(shownHoursMs) })}
                            </p>
                            <p
                                class="rise max-w-[22rem] text-xl leading-snug text-white/90"
                                style="--d: 360ms">
                                {m.year_in_review_intro_body({
                                    titles: num(review.titlesWatched),
                                    movies: moviesCount(review.moviesWatched),
                                    episodes: episodesCount(review.episodesWatched),
                                })}
                            </p>
                            <div
                                class="rise flex flex-wrap gap-2"
                                style="--d: 520ms"
                                aria-hidden="true">
                                <span class="chip">🎬 {num(review.moviesWatched)}</span>
                                <span class="chip">📺 {num(review.episodesWatched)}</span>
                                {#if review.longestStreakDays > 1}
                                    <span class="chip">🔥 {num(review.longestStreakDays)}</span>
                                {/if}
                            </div>
                        </div>
                    {:else if current === 'shows'}
                        {@const top = review.topShows[0]}
                        {@const rest = review.topShows.slice(1)}
                        <div class="flex flex-col gap-6 px-6 py-4">
                            <h3 class="rise title" style="--d: 0ms">
                                {m.year_in_review_shows_title()}
                            </h3>

                            <div class="rise relative flex items-end gap-4 pl-3" style="--d: 120ms">
                                <span class="rank-giant" aria-hidden="true">1</span>
                                <div class="poster-hero">
                                    <img
                                        src={posterSrc(top)}
                                        srcset={getCatalogPosterSrcSet(top.id)}
                                        sizes="160px"
                                        alt=""
                                        class="h-full w-full object-cover" />
                                </div>
                                <div class="relative min-w-0 pb-2">
                                    <p
                                        class="text-xs font-black uppercase tracking-widest text-amber-300">
                                        #1
                                    </p>
                                    <p
                                        class="line-clamp-3 text-2xl font-black leading-tight text-white">
                                        {top.title}
                                    </p>
                                    <p class="mt-1 text-sm text-white/75">
                                        {m.year_in_review_show_meta({
                                            episodes: episodesCount(top.episodesWatched ?? 0),
                                            hours: hours(top.watchTimeMs),
                                        })}
                                    </p>
                                </div>
                            </div>

                            {#if rest.length > 0}
                                <ol class="grid grid-cols-4 gap-3">
                                    {#each rest as show, i (show.id)}
                                        <li
                                            class="rise min-w-0"
                                            style="--d: {300 + i * 90}ms; --tilt: {i % 2 === 0
                                                ? -3
                                                : 3}deg">
                                            <div class="poster-small">
                                                <img
                                                    src={posterSrc(show)}
                                                    srcset={getCatalogPosterSrcSet(show.id)}
                                                    sizes="80px"
                                                    alt=""
                                                    loading="lazy"
                                                    class="h-full w-full object-cover" />
                                                <span class="rank-badge">{i + 2}</span>
                                            </div>
                                            <p
                                                class="mt-2 line-clamp-2 text-xs font-bold leading-tight text-white">
                                                {show.title}
                                            </p>
                                            <p class="text-[11px] text-white/65">
                                                {m.year_in_review_hours_short({
                                                    hours: hours(show.watchTimeMs),
                                                })}
                                            </p>
                                        </li>
                                    {/each}
                                </ol>
                            {/if}
                        </div>
                    {:else if current === 'journey'}
                        <div class="flex flex-col px-4 py-4">
                            <h3 class="rise title px-2" style="--d: 0ms">
                                {m.year_in_review_journey_title()}
                            </h3>
                            <p class="rise mb-2 px-2 text-white/75" style="--d: 80ms">
                                {m.year_in_review_journey_body()}
                            </p>
                            <!-- The road is a sibling of the list: an <ol> may only hold <li>. -->
                            <div
                                class="relative"
                                style="height: {review.journey.length * ROW}px"
                                bind:clientWidth={journeyWidth}>
                                <svg
                                    class="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
                                    aria-hidden="true">
                                    <defs>
                                        <linearGradient id="yir-road" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="0%" stop-color="#fde68a" />
                                            <stop offset="100%" stop-color="#f472b6" />
                                        </linearGradient>
                                        <marker
                                            id="yir-arrow"
                                            viewBox="0 0 10 10"
                                            refX="6"
                                            refY="5"
                                            markerWidth="5"
                                            markerHeight="5"
                                            orient="auto">
                                            <path d="M0,0 L10,5 L0,10 L3,5 z" fill="#fbcfe8" />
                                        </marker>
                                    </defs>
                                    {#each journeyPaths as d, i (i)}
                                        <g class="road" style="--d: {260 + i * 220}ms">
                                            <path {d} class="road-glow" />
                                            <path
                                                {d}
                                                class="road-line"
                                                pathLength="1"
                                                marker-end="url(#yir-arrow)" />
                                            <path {d} class="road-ants" />
                                        </g>
                                    {/each}
                                </svg>

                                <ol class="absolute inset-0">
                                    {#each journeyNodes as node, i (`${node.step.fromMonth}-${node.step.title.id}`)}
                                        {@const isTop = i === journeyTopIndex}
                                        <li
                                            class="absolute"
                                            style="left: {node.x - POSTER_W / 2}px; top: {node.y -
                                                POSTER_H /
                                                    2}px; width: {POSTER_W}px; height: {POSTER_H}px;">
                                            <div
                                                class="pop journey-poster"
                                                class:journey-top={isTop}
                                                style="--d: {140 + i * 220}ms; --tilt: {node.left
                                                    ? -4
                                                    : 4}deg">
                                                <img
                                                    src={posterSrc(node.step.title)}
                                                    srcset={getCatalogPosterSrcSet(
                                                        node.step.title.id,
                                                    )}
                                                    sizes="48px"
                                                    alt=""
                                                    loading="lazy"
                                                    class="h-full w-full object-cover" />
                                                {#if isTop}
                                                    <span class="crown" aria-hidden="true">★</span>
                                                {/if}
                                            </div>
                                            <div
                                                class="rise journey-label absolute flex flex-col justify-center"
                                                style="width: {journeyLabelWidth}px; --d: {200 +
                                                    i * 220}ms"
                                                class:journey-label-left={node.left}
                                                class:journey-label-right={!node.left}>
                                                <span class="month-pill">
                                                    {monthRange(
                                                        node.step.fromMonth,
                                                        node.step.toMonth,
                                                    )}
                                                </span>
                                                <span
                                                    class="mt-1 line-clamp-2 text-[13px] font-bold leading-tight text-white">
                                                    {node.step.title.title}
                                                </span>
                                                <span class="text-[11px] text-white/60">
                                                    {m.year_in_review_hours_short({
                                                        hours: hours(node.step.title.watchTimeMs),
                                                    })}
                                                </span>
                                            </div>
                                        </li>
                                    {/each}
                                </ol>
                            </div>
                        </div>
                    {:else if current === 'binge' && review.bingeRecord}
                        {@const binge = review.bingeRecord}
                        <div class="flex min-h-full flex-col justify-center gap-4 px-6 py-4">
                            <h3 class="rise title" style="--d: 0ms">
                                {m.year_in_review_binge_title()}
                            </h3>
                            <div class="binge-stage" aria-hidden="true">
                                <div class="deck">
                                    {#each bingeDeck as i (i)}
                                        <span
                                            class="deck-card"
                                            class:deck-top={i === bingeDeck.length - 1}
                                            style={deckStyle(i, bingeDeck.length)}>
                                            <img
                                                src={posterSrc(binge.title)}
                                                alt=""
                                                class="h-full w-full object-cover" />
                                        </span>
                                    {/each}
                                </div>
                                {#if bingeDay}
                                    <div class="pop calendar" style="--d: 120ms">
                                        <span class="cal-month">{bingeDay.month}</span>
                                        <span class="cal-day">{bingeDay.day}</span>
                                        <span class="cal-weekday">{bingeDay.weekday}</span>
                                    </div>
                                {/if}
                            </div>
                            {#if bingeDay}
                                <p class="sr-only">{bingeDay.full}</p>
                            {/if}
                            <p class="rise binge-number" style="--d: 700ms">
                                {num(binge.episodes)}
                                <span class="binge-unit">{m.year_in_review_episodes_label()}</span>
                            </p>
                            <p class="rise text-lg leading-snug text-white/90" style="--d: 820ms">
                                {m.year_in_review_binge_body({ title: binge.title.title })}
                            </p>
                        </div>
                    {:else if current === 'finished'}
                        {@const done = review.finishedShows}
                        <div class="flex flex-col gap-5 px-6 py-4">
                            <h3 class="rise title" style="--d: 0ms">
                                {#if done && review.abandonedShows.length > 0}
                                    {m.year_in_review_finished_title()}
                                {:else if done}
                                    {m.year_in_review_finished_label()}
                                {:else}
                                    {m.year_in_review_abandoned_label()}
                                {/if}
                            </h3>
                            {#if done}
                                <div class="rise flex items-center gap-4" style="--d: 100ms">
                                    <span class="done-count">{num(done.count)}</span>
                                    <div class="min-w-0">
                                        <p class="stat-label">
                                            {m.year_in_review_finished_label()}
                                        </p>
                                        <p class="text-sm text-white/70">
                                            {m.year_in_review_finished_note({ appName })}
                                        </p>
                                    </div>
                                </div>
                                <ol class="grid grid-cols-3 gap-3 sm:grid-cols-6">
                                    {#each done.titles as show, i (show.id)}
                                        <li
                                            class="pop min-w-0"
                                            style="--d: {200 + i * 90}ms; --tilt: {i % 2 === 0
                                                ? -2
                                                : 2}deg">
                                            <div class="poster-small">
                                                <img
                                                    src={posterSrc(show)}
                                                    alt=""
                                                    loading="lazy"
                                                    class="h-full w-full object-cover" />
                                                <span class="stamp" aria-hidden="true">✓</span>
                                            </div>
                                            <p
                                                class="mt-1.5 line-clamp-2 text-[11px] font-bold leading-tight text-white">
                                                {show.title}
                                            </p>
                                        </li>
                                    {/each}
                                </ol>
                            {/if}
                            {#if review.abandonedShows.length > 0}
                                <div class="flex flex-col gap-3">
                                    <p class="rise stat-label" style="--d: 600ms">
                                        {m.year_in_review_abandoned_label()}
                                    </p>
                                    {#each review.abandonedShows as left, i (left.title.id)}
                                        {@const pct = Math.round(
                                            (left.episodesWatched /
                                                Math.max(1, left.episodesTotal)) *
                                                100,
                                        )}
                                        <div class="rise hanging" style="--d: {680 + i * 110}ms">
                                            <div class="hanging-poster">
                                                <img
                                                    src={posterSrc(left.title)}
                                                    alt=""
                                                    loading="lazy"
                                                    class="h-full w-full object-cover" />
                                                <span class="paused" aria-hidden="true">
                                                    <i></i><i></i>
                                                </span>
                                            </div>
                                            <div class="min-w-0 flex-1">
                                                <p class="truncate font-bold text-white">
                                                    {left.title.title}
                                                </p>
                                                <div class="progress" aria-hidden="true">
                                                    <span
                                                        style="--w: {pct}%; --d: {820 + i * 110}ms"
                                                    ></span>
                                                </div>
                                                <p class="mt-1 text-xs text-white/65">
                                                    {m.year_in_review_abandoned_progress({
                                                        watched: num(left.episodesWatched),
                                                        total: num(left.episodesTotal),
                                                    })}
                                                </p>
                                            </div>
                                        </div>
                                    {/each}
                                </div>
                            {/if}
                        </div>
                    {:else if current === 'movies'}
                        {@const fan = review.topMovies}
                        <div class="relative flex flex-col gap-4 px-6 py-4">
                            <h3 class="rise title" style="--d: 0ms">
                                {m.year_in_review_movies_title()}
                            </h3>
                            <div class="spotlight" aria-hidden="true"></div>
                            <ol class="fan" aria-hidden="true">
                                {#each fan as movie, i (movie.id)}
                                    {@const order = fan.length === 3 ? [1, 0, 2][i] : i}
                                    {@const offset = order - (fan.length - 1) / 2}
                                    <li
                                        class="fan-card"
                                        class:fan-first={i === 0}
                                        style="--x: {offset * 82}%; --r: {offset *
                                            9}deg; --y: {Math.abs(offset) * 18}px; --z: {10 -
                                            Math.abs(offset)}; --d: {180 + i * 160}ms">
                                        <img
                                            src={posterSrc(movie)}
                                            srcset={getCatalogPosterSrcSet(movie.id)}
                                            sizes="160px"
                                            alt=""
                                            loading="lazy"
                                            class="h-full w-full object-cover" />
                                        <span class="rank-badge">{i + 1}</span>
                                    </li>
                                {/each}
                            </ol>
                            <ol class="relative flex flex-col gap-2">
                                {#each fan as movie, i (movie.id)}
                                    <li
                                        class="rise flex items-baseline gap-3"
                                        style="--d: {520 + i * 90}ms">
                                        <span class="w-5 text-right font-black text-amber-300">
                                            {i + 1}
                                        </span>
                                        <span class="min-w-0 flex-1 truncate font-bold text-white">
                                            {movie.title}
                                        </span>
                                        <span class="shrink-0 text-sm text-white/70">
                                            {#if (movie.timesFinished ?? 0) >= 2}
                                                {m.year_in_review_movie_repeat({
                                                    count: movie.timesFinished ?? 0,
                                                })}
                                            {:else}
                                                {m.year_in_review_hours_short({
                                                    hours: hours(movie.watchTimeMs),
                                                })}
                                            {/if}
                                        </span>
                                    </li>
                                {/each}
                            </ol>
                        </div>
                    {:else if current === 'people'}
                        {@const actor = review.favoriteActor}
                        {@const director = review.favoriteDirector}
                        <div class="flex flex-col gap-5 px-6 py-4">
                            <h3 class="rise title" style="--d: 0ms">
                                {m.year_in_review_people_title()}
                            </h3>
                            {#if actor}
                                <div class="orbit" aria-hidden="true">
                                    <span class="orbit-ring"></span>
                                    <span class="pop spot" style="--d: 120ms">
                                        {initials(actor.name)}
                                    </span>
                                    {#each actor.titles as t, i (t.id)}
                                        <span
                                            class="orbit-slot"
                                            style="--a: {ORBIT_ANGLES[i % ORBIT_ANGLES.length]}deg">
                                            <span
                                                class="pop orbit-poster"
                                                style="--d: {300 + i * 120}ms; --tilt: {i % 2 === 0
                                                    ? -6
                                                    : 6}deg">
                                                <img
                                                    src={posterSrc(t)}
                                                    alt=""
                                                    loading="lazy"
                                                    class="h-full w-full object-cover" />
                                            </span>
                                        </span>
                                    {/each}
                                </div>
                                <div class="-mt-2 text-center">
                                    <p class="rise person-name" style="--d: 500ms">{actor.name}</p>
                                    <p class="rise mt-1 text-white/80" style="--d: 600ms">
                                        {m.year_in_review_actor_body({
                                            count: num(actor.titleCount),
                                        })}
                                    </p>
                                    <p class="sr-only">
                                        {actor.titles.map((t) => t.title).join(', ')}
                                    </p>
                                </div>
                            {/if}
                            {#if director}
                                <div class="rise stat-tile director-tile" style="--d: 720ms">
                                    <div class="min-w-0 flex-1">
                                        <span class="stat-label">
                                            🎬 {m.year_in_review_director_label()}
                                        </span>
                                        <p class="stat-value truncate">{director.name}</p>
                                        <p class="text-xs text-white/65">
                                            {m.year_in_review_director_body({
                                                count: num(director.titleCount),
                                            })}
                                        </p>
                                        <p class="sr-only">
                                            {director.titles.map((t) => t.title).join(', ')}
                                        </p>
                                    </div>
                                    <div class="flex shrink-0 -space-x-4" aria-hidden="true">
                                        {#each director.titles.slice(0, 3) as t, i (t.id)}
                                            <span
                                                class="director-poster"
                                                style="--tilt: {(i - 1) * 7}deg; z-index: {3 - i}">
                                                <img
                                                    src={posterSrc(t)}
                                                    alt=""
                                                    loading="lazy"
                                                    class="h-full w-full object-cover" />
                                            </span>
                                        {/each}
                                    </div>
                                </div>
                            {/if}
                        </div>
                    {:else if current === 'decades' && review.decades}
                        {@const dec = review.decades}
                        {@const topShare =
                            dec.shares.find((s) => s.decade === dec.topDecade)?.percentage ?? 0}
                        {@const crowded = dec.shares.length > 7}
                        <div class="flex flex-col gap-4 px-6 py-4">
                            <h3 class="rise title" style="--d: 0ms">
                                {m.year_in_review_decades_title()}
                            </h3>
                            <p class="rise decade-hero" style="--d: 100ms">
                                {decadeLabel(dec.topDecade)}
                            </p>
                            <p class="rise -mt-2 text-white/80" style="--d: 180ms">
                                {m.year_in_review_decades_body({ percentage: topShare })}
                            </p>
                            <ul class="sr-only">
                                {#each dec.shares as share (share.decade)}
                                    <li>{decadeLabel(share.decade)}: {share.percentage}%</li>
                                {/each}
                            </ul>
                            <ol class="bars" aria-hidden="true">
                                {#each dec.shares as share, i (share.decade)}
                                    {@const isTop = share.decade === dec.topDecade}
                                    <li class="bar-col">
                                        <span
                                            class="bar-pct"
                                            class:invisible={crowded && !isTop}
                                            style="--d: {500 + i * 80}ms">
                                            {share.percentage}%
                                        </span>
                                        <span class="bar-track">
                                            <span
                                                class="bar"
                                                class:bar-top={isTop}
                                                style="--h: {Math.max(
                                                    4,
                                                    (share.percentage / decadeMax) * 100,
                                                )}%; --d: {260 + i * 80}ms"></span>
                                        </span>
                                        <span
                                            class="bar-label"
                                            class:invisible={crowded && !isTop && i % 2 === 1}>
                                            {decadeShort(share.decade)}
                                        </span>
                                    </li>
                                {/each}
                            </ol>
                            {#if dec.oldest && dec.newest}
                                <div class="rise timeline" style="--d: 700ms">
                                    {#each [{ t: dec.oldest, label: m.year_in_review_oldest() }, { t: dec.newest, label: m.year_in_review_newest() }] as end, i (i)}
                                        <div
                                            class="timeline-end"
                                            class:timeline-end-right={i === 1}>
                                            <span class="timeline-poster">
                                                <img
                                                    src={posterSrc(end.t)}
                                                    alt=""
                                                    loading="lazy"
                                                    class="h-full w-full object-cover" />
                                            </span>
                                            <span class="stat-label">{end.label}</span>
                                            <span class="timeline-year">{end.t.year}</span>
                                            <span
                                                class="line-clamp-2 text-xs font-bold leading-tight text-white/90">
                                                {end.t.title}
                                            </span>
                                        </div>
                                        {#if i === 0}
                                            <span class="timeline-line" aria-hidden="true"></span>
                                        {/if}
                                    {/each}
                                </div>
                            {/if}
                        </div>
                    {:else if current === 'genres'}
                        <div class="flex h-full flex-col px-6 py-4">
                            <h3 class="rise title" style="--d: 0ms">
                                {m.year_in_review_genres_title()}
                            </h3>
                            <ul
                                class="relative mx-auto mt-6 w-full max-w-[22rem]"
                                style="height: 330px">
                                {#each review.topGenres as genre, i (`${i}-${genre.name}`)}
                                    {@const size = bubbleSize(genre.percentage)}
                                    <li
                                        class="bubble pop"
                                        style="{BUBBLE_SLOTS[
                                            i % BUBBLE_SLOTS.length
                                        ]}; width: {size}px; height: {size}px; background: {BUBBLE_COLORS[
                                            i % BUBBLE_COLORS.length
                                        ]}; --d: {150 + i * 200}ms">
                                        <span class="text-3xl font-black leading-none">
                                            {genre.percentage}%
                                        </span>
                                        <span
                                            class="mt-1 max-w-[85%] text-center text-sm font-bold leading-tight">
                                            {genreLabel(genre)}
                                        </span>
                                    </li>
                                {/each}
                            </ul>
                        </div>
                    {:else if current === 'rhythm'}
                        <div class="flex flex-col gap-4 px-6 py-4">
                            <h3 class="rise title" style="--d: 0ms">
                                {m.year_in_review_rhythm_title()}
                            </h3>

                            {#if review.peakHour !== undefined}
                                <div class="pop relative mx-auto" style="--d: 120ms">
                                    <svg
                                        viewBox="0 0 {CLOCK * 2} {CLOCK * 2}"
                                        class="h-60 w-60"
                                        aria-hidden="true">
                                        <defs>
                                            <linearGradient
                                                id="yir-arc"
                                                x1="0"
                                                y1="0"
                                                x2="1"
                                                y2="1">
                                                <stop offset="0%" stop-color="#67e8f9" />
                                                <stop offset="100%" stop-color="#a78bfa" />
                                            </linearGradient>
                                            <filter
                                                id="yir-glow"
                                                x="-50%"
                                                y="-50%"
                                                width="200%"
                                                height="200%">
                                                <feGaussianBlur stdDeviation="4" />
                                            </filter>
                                        </defs>
                                        <circle
                                            cx={CLOCK}
                                            cy={CLOCK}
                                            r={CLOCK_R}
                                            fill="none"
                                            stroke="rgb(255 255 255 / 0.12)"
                                            stroke-width="14" />
                                        {#each HOURS_OF_DAY as h (h)}
                                            {@const a = polar(h, CLOCK_R - 16)}
                                            {@const b = polar(h, CLOCK_R - (h % 6 === 0 ? 24 : 20))}
                                            <line
                                                x1={a.x}
                                                y1={a.y}
                                                x2={b.x}
                                                y2={b.y}
                                                stroke="rgb(255 255 255 / {h % 6 === 0
                                                    ? 0.6
                                                    : 0.25})"
                                                stroke-width={h % 6 === 0 ? 2 : 1}
                                                stroke-linecap="round" />
                                        {/each}
                                        {#each [0, 6, 12, 18] as h (h)}
                                            {@const p = polar(h, CLOCK_R + 20)}
                                            <text
                                                x={p.x}
                                                y={p.y}
                                                text-anchor="middle"
                                                dominant-baseline="central"
                                                font-size="10"
                                                fill="rgb(255 255 255 / 0.55)">
                                                {h}
                                            </text>
                                        {/each}
                                        {#if windowArc}
                                            <path
                                                d={windowArc}
                                                class="clock-arc"
                                                fill="none"
                                                stroke="url(#yir-arc)"
                                                stroke-width="14"
                                                stroke-linecap="round"
                                                pathLength="1" />
                                        {/if}
                                        {#if peakDot}
                                            <circle
                                                cx={peakDot.x}
                                                cy={peakDot.y}
                                                r="12"
                                                fill="#fde68a"
                                                filter="url(#yir-glow)" />
                                            <circle
                                                cx={peakDot.x}
                                                cy={peakDot.y}
                                                r="7"
                                                fill="#fff7d6" />
                                        {/if}
                                    </svg>
                                    <div
                                        class="absolute inset-0 flex flex-col items-center justify-center text-center">
                                        <span
                                            class="text-[10px] font-bold uppercase tracking-widest text-white/60">
                                            {m.year_in_review_peak_hour()}
                                        </span>
                                        <span class="text-2xl font-black text-white">
                                            {hourLabel(review.peakHour)}
                                        </span>
                                    </div>
                                </div>
                                {#if review.typicalWindow}
                                    <p
                                        class="rise text-center text-sm text-white/75"
                                        style="--d: 300ms">
                                        {m.year_in_review_window({
                                            start: review.typicalWindow.start,
                                            end: review.typicalWindow.end,
                                        })}
                                    </p>
                                {/if}
                            {/if}

                            <div class="grid grid-cols-2 gap-3">
                                {#if review.peakWeekday !== undefined}
                                    <div class="rise stat-tile" style="--d: 420ms">
                                        <span class="stat-label">
                                            {m.year_in_review_peak_day()}
                                        </span>
                                        <span class="stat-value">
                                            {weekdayName(review.peakWeekday)}
                                        </span>
                                    </div>
                                {/if}
                                {#if review.longestStreakDays > 1}
                                    <div class="rise stat-tile stat-fire" style="--d: 520ms">
                                        <span class="stat-label">{m.year_in_review_streak()}</span>
                                        <span class="stat-value">
                                            🔥 {m.year_in_review_streak_days({
                                                days: num(review.longestStreakDays),
                                            })}
                                        </span>
                                    </div>
                                {/if}
                            </div>
                        </div>
                    {:else}
                        <div
                            class="relative flex h-full flex-col justify-end overflow-hidden px-6 py-6">
                            {#if collage.length > 0}
                                <div class="collage" aria-hidden="true">
                                    {#each collage as t, i (i)}
                                        <img
                                            src={posterSrc(t)}
                                            alt=""
                                            loading="lazy"
                                            style="--d: {i * 50}ms" />
                                    {/each}
                                </div>
                            {/if}
                            <div class="relative flex flex-col gap-4">
                                <p class="rise hero-outro" style="--d: 200ms">
                                    {m.year_in_review_outro_title({ year: review.year })}
                                </p>
                                <p class="rise text-xl text-white/90" style="--d: 340ms">
                                    {m.year_in_review_outro_body({ appName })}
                                </p>
                                <a
                                    href={resolve('/my-stats')}
                                    class="rise cta mt-2 self-start rounded-full px-6 py-3 font-bold shadow-lg shadow-black/30"
                                    style="--d: 480ms"
                                    onclick={close}>
                                    {m.year_in_review_all_stats()}
                                </a>
                            </div>
                        </div>
                    {/if}
                {/key}
            </div>
        </div>
        <div class="scroll-fade" class:scroll-fade-on={moreBelow} aria-hidden="true"></div>
    </div>

    <!-- Footer -->
    <div
        class="relative z-10 flex items-center justify-between gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
        <button
            type="button"
            class="nav-btn"
            aria-label={m.year_in_review_previous()}
            disabled={index === 0}
            onclick={previous}>
            <Icon src={ChevronLeft} class="h-6 w-6" aria-hidden="true" />
        </button>
        {#if canDismiss}
            <button
                type="button"
                class="rounded-full px-4 py-2 text-sm font-medium text-white/75 underline-offset-4 hover:text-white hover:underline"
                disabled={dismissing}
                onclick={dismiss}>
                {m.year_in_review_dismiss()}
            </button>
        {/if}
        <button
            type="button"
            class="nav-btn nav-next"
            class:nav-more={moreBelow}
            aria-label={moreBelow ? m.year_in_review_more() : m.year_in_review_next()}
            disabled={index === slides.length - 1 && !moreBelow}
            onclick={forward}>
            <Icon src={moreBelow ? ChevronDown : ChevronRight} class="h-6 w-6" aria-hidden="true" />
        </button>
    </div>
</div>

<style>
    .yir {
        --c1: #7c3aed;
        --c2: #db2777;
        --c3: #2563eb;
        position: relative;
        display: flex;
        flex-direction: column;
        width: 100vw;
        height: 100dvh;
        padding-top: env(safe-area-inset-top);
        color: white;
        background: #0b0f1e;
        overflow: hidden;
        touch-action: pan-y;
        user-select: none;
    }

    /* One palette per card. */
    .yir[data-slide='shows'] {
        --c1: #f59e0b;
        --c2: #dc2626;
        --c3: #7c3aed;
    }
    .yir[data-slide='journey'] {
        --c1: #0ea5e9;
        --c2: #ec4899;
        --c3: #8b5cf6;
    }
    .yir[data-slide='movies'] {
        --c1: #e11d48;
        --c2: #f59e0b;
        --c3: #1e3a8a;
    }
    .yir[data-slide='binge'] {
        --c1: #f97316;
        --c2: #e11d48;
        --c3: #facc15;
    }
    .yir[data-slide='finished'] {
        --c1: #16a34a;
        --c2: #0d9488;
        --c3: #9333ea;
    }
    .yir[data-slide='people'] {
        --c1: #db2777;
        --c2: #7c3aed;
        --c3: #f59e0b;
    }
    .yir[data-slide='decades'] {
        --c1: #b45309;
        --c2: #7c2d12;
        --c3: #0f766e;
    }
    .yir[data-slide='genres'] {
        --c1: #10b981;
        --c2: #6366f1;
        --c3: #f43f5e;
    }
    .yir[data-slide='rhythm'] {
        --c1: #1d4ed8;
        --c2: #06b6d4;
        --c3: #7c3aed;
    }
    .yir[data-slide='outro'] {
        --c1: #a855f7;
        --c2: #f97316;
        --c3: #ec4899;
    }

    /* Desktop floating band of the modal container: a story-sized card. */
    @media (min-width: 1024px) and (min-height: 720px) {
        .yir {
            width: 440px;
            height: min(800px, 92vh);
            padding-top: 0;
            border-radius: 1.75rem;
            box-shadow:
                0 30px 80px -20px rgb(0 0 0 / 0.8),
                0 0 0 1px rgb(255 255 255 / 0.08);
        }
    }

    .cards {
        scrollbar-width: none;
    }
    .cards::-webkit-scrollbar {
        display: none;
    }

    /* ── Background ──────────────────────────────────────────────── */
    .orbs {
        position: absolute;
        inset: 0;
        overflow: hidden;
        pointer-events: none;
    }
    .orb {
        position: absolute;
        width: 75%;
        aspect-ratio: 1;
        border-radius: 9999px;
        filter: blur(60px);
        opacity: 0.7;
        transition: background-color 900ms ease;
        animation: drift 14s ease-in-out infinite alternate;
    }
    .orb-a {
        background-color: var(--c1);
        top: -20%;
        left: -25%;
    }
    .orb-b {
        background-color: var(--c2);
        bottom: -25%;
        right: -25%;
        animation-delay: -5s;
    }
    .orb-c {
        background-color: var(--c3);
        top: 35%;
        left: 40%;
        width: 45%;
        opacity: 0.4;
        animation-delay: -9s;
    }
    .grain {
        position: absolute;
        inset: 0;
        opacity: 0.12;
        mix-blend-mode: overlay;
        background-image: radial-gradient(rgb(255 255 255 / 0.5) 1px, transparent 1px);
        background-size: 3px 3px;
    }
    @keyframes drift {
        from {
            transform: translate(0, 0) scale(1);
        }
        to {
            transform: translate(8%, 6%) scale(1.15);
        }
    }

    /* ── Entry animations ────────────────────────────────────────── */
    .rise {
        animation: rise 650ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
        animation-delay: var(--d, 0ms);
    }
    .pop {
        animation: pop 600ms cubic-bezier(0.34, 1.56, 0.64, 1) both;
        animation-delay: var(--d, 0ms);
    }
    @keyframes rise {
        from {
            opacity: 0;
            translate: 0 18px;
        }
        to {
            opacity: 1;
            translate: 0 0;
        }
    }
    @keyframes pop {
        from {
            opacity: 0;
            scale: 0.6;
        }
        to {
            opacity: 1;
            scale: 1;
        }
    }
    @keyframes fade-in {
        from {
            opacity: 0;
        }
        to {
            opacity: 1;
        }
    }
    @keyframes draw {
        to {
            stroke-dashoffset: 0;
        }
    }

    /* ── Type ────────────────────────────────────────────────────── */
    .title {
        font-size: 2rem;
        font-weight: 900;
        line-height: 1.05;
        letter-spacing: -0.02em;
    }
    .kicker {
        font-size: 0.8rem;
        font-weight: 800;
        letter-spacing: 0.3em;
        color: rgb(255 255 255 / 0.7);
    }
    .hero-number {
        font-size: clamp(3.5rem, 16vw, 5rem);
        font-weight: 900;
        line-height: 0.95;
        letter-spacing: -0.04em;
        background: linear-gradient(120deg, #fff 20%, #fde68a 55%, #f9a8d4 90%);
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
        font-variant-numeric: tabular-nums;
    }
    .giant-year {
        position: absolute;
        right: -0.1em;
        bottom: 0.1em;
        font-size: 10rem;
        font-weight: 900;
        line-height: 1;
        letter-spacing: -0.06em;
        color: transparent;
        -webkit-text-stroke: 1.5px rgb(255 255 255 / 0.14);
        pointer-events: none;
        animation: fade-in 1200ms ease both;
    }
    .chip {
        border-radius: 9999px;
        background: rgb(255 255 255 / 0.12);
        border: 1px solid rgb(255 255 255 / 0.18);
        padding: 0.35rem 0.8rem;
        font-weight: 700;
        font-size: 0.875rem;
        backdrop-filter: blur(8px);
    }

    /* ── Shows ───────────────────────────────────────────────────── */
    .rank-giant {
        position: absolute;
        right: -0.5rem;
        top: -3.5rem;
        font-size: 9rem;
        font-weight: 900;
        line-height: 1;
        color: transparent;
        -webkit-text-stroke: 2px rgb(253 230 138 / 0.4);
        pointer-events: none;
    }
    .poster-hero {
        position: relative;
        flex-shrink: 0;
        width: 9rem;
        aspect-ratio: 2 / 3;
        border-radius: 0.9rem;
        overflow: hidden;
        rotate: -4deg;
        background: rgb(255 255 255 / 0.1);
        box-shadow:
            0 20px 40px -10px rgb(0 0 0 / 0.7),
            0 0 0 2px rgb(253 230 138 / 0.6),
            0 0 40px rgb(245 158 11 / 0.45);
    }
    .poster-small {
        position: relative;
        aspect-ratio: 2 / 3;
        border-radius: 0.6rem;
        overflow: hidden;
        background: rgb(255 255 255 / 0.1);
        rotate: var(--tilt, 0deg);
        box-shadow: 0 10px 24px -8px rgb(0 0 0 / 0.7);
    }
    .rank-badge {
        position: absolute;
        left: 0.3rem;
        top: 0.3rem;
        display: grid;
        place-items: center;
        width: 1.5rem;
        height: 1.5rem;
        border-radius: 9999px;
        background: rgb(0 0 0 / 0.65);
        font-size: 0.75rem;
        font-weight: 900;
        backdrop-filter: blur(4px);
    }

    /* ── Journey ─────────────────────────────────────────────────── */
    .road {
        animation: fade-in 300ms ease both;
        animation-delay: var(--d, 0ms);
    }
    .road-glow {
        fill: none;
        stroke: #f472b6;
        stroke-width: 8;
        stroke-linecap: round;
        opacity: 0.3;
        filter: blur(4px);
    }
    .road-line {
        fill: none;
        stroke: url(#yir-road);
        stroke-width: 2.5;
        stroke-linecap: round;
        stroke-dasharray: 1;
        stroke-dashoffset: 1;
        animation: draw 600ms ease-out both;
        animation-delay: var(--d, 0ms);
    }
    .road-ants {
        fill: none;
        stroke: rgb(255 255 255 / 0.9);
        stroke-width: 3;
        stroke-linecap: round;
        stroke-dasharray: 0.1 12;
        animation: ants 1.1s linear infinite;
    }
    @keyframes ants {
        to {
            stroke-dashoffset: -12.1;
        }
    }
    .journey-poster {
        position: relative;
        width: 100%;
        height: 100%;
        rotate: var(--tilt, 0deg);
    }
    .journey-poster img {
        border-radius: 0.5rem;
        background: rgb(255 255 255 / 0.1);
        box-shadow:
            0 10px 22px -6px rgb(0 0 0 / 0.75),
            0 0 0 2px rgb(255 255 255 / 0.85);
    }
    .journey-top img {
        box-shadow:
            0 10px 22px -6px rgb(0 0 0 / 0.75),
            0 0 0 2px #fde68a,
            0 0 24px rgb(253 230 138 / 0.7);
    }
    .crown {
        position: absolute;
        top: -0.7rem;
        right: -0.6rem;
        display: grid;
        place-items: center;
        width: 1.4rem;
        height: 1.4rem;
        border-radius: 9999px;
        background: #fde68a;
        color: #78350f;
        font-size: 0.75rem;
        box-shadow: 0 2px 8px rgb(0 0 0 / 0.5);
    }
    /* Labels sit outside the poster: left of it for left nodes, right otherwise. */
    .journey-label {
        top: 0;
        height: 100%;
    }
    .journey-label-left {
        right: calc(100% + 12px);
        text-align: right;
        align-items: flex-end;
    }
    .journey-label-right {
        left: calc(100% + 12px);
        align-items: flex-start;
    }
    .month-pill {
        display: inline-block;
        border-radius: 9999px;
        background: rgb(255 255 255 / 0.16);
        border: 1px solid rgb(255 255 255 / 0.22);
        padding: 0.05rem 0.5rem;
        font-size: 0.68rem;
        font-weight: 800;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        white-space: nowrap;
    }

    /* ── Movies ──────────────────────────────────────────────────── */
    .spotlight {
        position: absolute;
        left: 50%;
        top: 3.5rem;
        width: 90%;
        height: 20rem;
        translate: -50% 0;
        background: radial-gradient(50% 60% at 50% 40%, rgb(255 236 200 / 0.28), transparent 70%);
        pointer-events: none;
    }
    .fan {
        position: relative;
        height: 15rem;
        margin: 0.5rem 0 1rem;
    }
    .fan-card {
        position: absolute;
        left: 50%;
        top: 0;
        width: 8.5rem;
        aspect-ratio: 2 / 3;
        border-radius: 0.8rem;
        overflow: hidden;
        background: rgb(255 255 255 / 0.1);
        z-index: var(--z, 1);
        transform: translateX(calc(-50% + var(--x, 0%))) translateY(var(--y, 0))
            rotate(var(--r, 0deg));
        box-shadow:
            0 24px 40px -12px rgb(0 0 0 / 0.8),
            0 0 0 1px rgb(255 255 255 / 0.15);
        animation: deal 700ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
        animation-delay: var(--d, 0ms);
    }
    .fan-first {
        box-shadow:
            0 24px 40px -12px rgb(0 0 0 / 0.8),
            0 0 0 2px #fde68a,
            0 0 36px rgb(253 230 138 / 0.5);
    }
    @keyframes deal {
        from {
            opacity: 0;
            transform: translateX(-50%) translateY(60px) rotate(0deg) scale(0.85);
        }
    }

    /* ── Binge ───────────────────────────────────────────────────── */
    .binge-stage {
        position: relative;
        height: 15rem;
    }
    .deck {
        position: absolute;
        left: 58%;
        bottom: 0.5rem;
        width: 7.5rem;
        aspect-ratio: 2 / 3;
    }
    .deck-card {
        position: absolute;
        inset: 0;
        border-radius: 0.7rem;
        overflow: hidden;
        background: #1f2937;
        transform-origin: 50% 120%;
        transform: translateX(calc(-50% + var(--x, 0px))) rotate(var(--r, 0deg));
        box-shadow:
            0 14px 30px -10px rgb(0 0 0 / 0.8),
            0 0 0 1px rgb(255 255 255 / 0.2);
        animation: deal-fan 650ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
        animation-delay: var(--d, 0ms);
    }
    .deck-card:not(.deck-top) img {
        filter: brightness(0.55) saturate(0.8);
    }
    .deck-top {
        box-shadow:
            0 18px 36px -10px rgb(0 0 0 / 0.85),
            0 0 0 2px #fde68a,
            0 0 30px rgb(251 146 60 / 0.55);
    }
    @keyframes deal-fan {
        from {
            opacity: 0;
            transform: translateX(-50%) translateY(40px) rotate(0deg) scale(0.9);
        }
    }
    .calendar {
        position: absolute;
        left: 0;
        top: 0.5rem;
        z-index: 20;
        display: flex;
        flex-direction: column;
        align-items: center;
        width: 7rem;
        padding-bottom: 0.6rem;
        border-radius: 0.8rem;
        overflow: hidden;
        background: #fffaf0;
        color: #111827;
        rotate: -8deg;
        box-shadow: 0 18px 36px -12px rgb(0 0 0 / 0.75);
        /* Torn bottom edge */
        mask-image: radial-gradient(circle at 6px 100%, transparent 4px, black 4.5px);
        mask-size: 12px 100%;
        -webkit-mask-image: radial-gradient(circle at 6px 100%, transparent 4px, black 4.5px);
        -webkit-mask-size: 12px 100%;
    }
    .cal-month {
        width: 100%;
        padding: 0.3rem 0;
        text-align: center;
        font-size: 0.7rem;
        font-weight: 900;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: white;
        background: linear-gradient(90deg, #ef4444, #f97316);
    }
    .cal-day {
        font-size: 3.25rem;
        font-weight: 900;
        line-height: 1.05;
        letter-spacing: -0.04em;
    }
    .cal-weekday {
        font-size: 0.72rem;
        font-weight: 700;
        color: #6b7280;
    }
    .binge-number {
        font-size: clamp(3rem, 14vw, 4.25rem);
        font-weight: 900;
        line-height: 0.95;
        letter-spacing: -0.04em;
        background: linear-gradient(120deg, #fff 10%, #fdba74 50%, #f43f5e 95%);
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
    }
    .binge-unit {
        font-size: 1.25rem;
        letter-spacing: 0;
    }

    /* ── Finished / left hanging ─────────────────────────────────── */
    .done-count {
        font-size: 4rem;
        font-weight: 900;
        line-height: 0.9;
        letter-spacing: -0.05em;
        background: linear-gradient(160deg, #bbf7d0, #22c55e);
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
    }
    .stamp {
        position: absolute;
        right: 0.3rem;
        bottom: 0.3rem;
        display: grid;
        place-items: center;
        width: 1.7rem;
        height: 1.7rem;
        border-radius: 9999px;
        background: #22c55e;
        color: white;
        font-size: 0.95rem;
        font-weight: 900;
        rotate: -12deg;
        box-shadow:
            0 0 0 2px rgb(255 255 255 / 0.9),
            0 4px 12px rgb(0 0 0 / 0.5);
    }
    .hanging {
        display: flex;
        align-items: center;
        gap: 0.85rem;
        border-radius: 1rem;
        padding: 0.6rem;
        background: rgb(255 255 255 / 0.07);
        border: 1px dashed rgb(255 255 255 / 0.22);
    }
    .hanging-poster {
        position: relative;
        flex-shrink: 0;
        width: 2.75rem;
        aspect-ratio: 2 / 3;
        border-radius: 0.4rem;
        overflow: hidden;
        background: rgb(255 255 255 / 0.1);
    }
    .hanging-poster img {
        filter: grayscale(0.85) brightness(0.7);
    }
    .paused {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 3px;
        background: rgb(0 0 0 / 0.25);
    }
    .paused i {
        width: 4px;
        height: 14px;
        border-radius: 1px;
        background: white;
        box-shadow: 0 1px 4px rgb(0 0 0 / 0.6);
    }
    .progress {
        position: relative;
        height: 0.4rem;
        margin-top: 0.4rem;
        border-radius: 9999px;
        background: rgb(255 255 255 / 0.15);
        overflow: hidden;
    }
    .progress span {
        position: absolute;
        inset: 0 auto 0 0;
        width: var(--w, 0%);
        border-radius: 9999px;
        background: linear-gradient(90deg, #fbbf24, #f87171);
        animation: grow 900ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
        animation-delay: var(--d, 0ms);
    }
    @keyframes grow {
        from {
            width: 0;
        }
    }

    /* ── People ──────────────────────────────────────────────────── */
    .orbit {
        position: relative;
        width: 17rem;
        height: 15rem;
        margin: 0 auto;
    }
    .orbit-ring {
        position: absolute;
        left: 50%;
        top: 50%;
        width: 13rem;
        height: 13rem;
        translate: -50% -50%;
        border-radius: 9999px;
        border: 1.5px dashed rgb(255 255 255 / 0.3);
        animation: spin 40s linear infinite;
    }
    @keyframes spin {
        to {
            rotate: 360deg;
        }
    }
    .spot {
        position: absolute;
        left: 50%;
        top: 50%;
        display: grid;
        place-items: center;
        width: 6.5rem;
        height: 6.5rem;
        margin: -3.25rem 0 0 -3.25rem;
        border-radius: 9999px;
        font-size: 2.25rem;
        font-weight: 900;
        letter-spacing: -0.03em;
        background:
            radial-gradient(circle at 35% 30%, rgb(255 255 255 / 0.45), transparent 55%),
            linear-gradient(135deg, #f472b6, #8b5cf6);
        box-shadow:
            0 0 0 4px rgb(255 255 255 / 0.15),
            0 0 50px rgb(244 114 182 / 0.6);
    }
    .orbit-slot {
        position: absolute;
        left: 50%;
        top: 50%;
        width: 0;
        height: 0;
        transform: rotate(var(--a)) translateY(-6.5rem) rotate(calc(-1 * var(--a)));
    }
    .orbit-poster {
        position: absolute;
        left: -1.75rem;
        top: -2.6rem;
        width: 3.5rem;
        aspect-ratio: 2 / 3;
        border-radius: 0.5rem;
        overflow: hidden;
        rotate: var(--tilt, 0deg);
        background: rgb(255 255 255 / 0.1);
        box-shadow:
            0 10px 22px -6px rgb(0 0 0 / 0.75),
            0 0 0 2px rgb(255 255 255 / 0.85);
    }
    .person-name {
        font-size: 1.9rem;
        font-weight: 900;
        line-height: 1.05;
        letter-spacing: -0.02em;
        background: linear-gradient(120deg, #fff 30%, #fbcfe8 75%);
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
    }
    .stat-tile.director-tile {
        flex-direction: row;
        align-items: center;
        gap: 1rem;
    }
    .director-poster {
        position: relative;
        display: block;
        width: 2.6rem;
        aspect-ratio: 2 / 3;
        border-radius: 0.35rem;
        overflow: hidden;
        rotate: var(--tilt, 0deg);
        background: rgb(255 255 255 / 0.1);
        box-shadow:
            0 6px 14px -4px rgb(0 0 0 / 0.8),
            0 0 0 1.5px rgb(255 255 255 / 0.7);
    }

    /* ── Decades ─────────────────────────────────────────────────── */
    .decade-hero {
        font-size: clamp(3rem, 15vw, 4.5rem);
        font-weight: 900;
        line-height: 0.95;
        letter-spacing: -0.04em;
        background: linear-gradient(120deg, #fef3c7 10%, #fbbf24 50%, #f97316 90%);
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
    }
    .bars {
        display: flex;
        align-items: flex-end;
        gap: 0.4rem;
        height: 9.5rem;
        padding-top: 1.25rem;
    }
    .bar-col {
        display: flex;
        flex: 1;
        flex-direction: column;
        align-items: center;
        justify-content: flex-end;
        gap: 0.3rem;
        height: 100%;
        min-width: 0;
    }
    /* The bar's height is a share of this track alone, so the labels above
       and below never squeeze it. */
    .bar-track {
        display: flex;
        flex: 1;
        min-height: 0;
        width: 100%;
        align-items: flex-end;
        justify-content: center;
    }
    .bar {
        width: 100%;
        max-width: 2.5rem;
        height: var(--h, 4%);
        border-radius: 0.5rem 0.5rem 0.2rem 0.2rem;
        background: rgb(255 255 255 / 0.22);
        transform-origin: bottom;
        animation: rise-bar 800ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
        animation-delay: var(--d, 0ms);
    }
    .bar-top {
        background: linear-gradient(to top, #f97316, #fde68a);
        box-shadow: 0 0 24px rgb(251 191 36 / 0.55);
    }
    @keyframes rise-bar {
        from {
            scale: 1 0;
        }
    }
    .bar-pct {
        font-size: 0.65rem;
        font-weight: 800;
        color: rgb(255 255 255 / 0.75);
        animation: fade-in 400ms ease both;
        animation-delay: var(--d, 0ms);
    }
    .bar-label {
        font-size: 0.7rem;
        font-weight: 800;
        color: rgb(255 255 255 / 0.7);
        white-space: nowrap;
    }
    .timeline {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        margin-top: 0.5rem;
    }
    .timeline-end {
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
        width: 6.5rem;
        flex-shrink: 0;
    }
    .timeline-end-right {
        align-items: flex-end;
        text-align: right;
    }
    .timeline-poster {
        display: block;
        width: 3.25rem;
        aspect-ratio: 2 / 3;
        border-radius: 0.45rem;
        overflow: hidden;
        background: rgb(255 255 255 / 0.1);
        box-shadow:
            0 10px 22px -6px rgb(0 0 0 / 0.75),
            0 0 0 2px rgb(255 255 255 / 0.8);
    }
    .timeline-year {
        font-size: 1.5rem;
        font-weight: 900;
        line-height: 1;
        font-variant-numeric: tabular-nums;
    }
    .timeline-line {
        position: relative;
        flex: 1;
        height: 2px;
        align-self: center;
        background: linear-gradient(90deg, rgb(255 255 255 / 0.3), #fbbf24);
    }
    .timeline-line::after {
        content: '';
        position: absolute;
        right: -2px;
        top: 50%;
        width: 0.6rem;
        height: 0.6rem;
        border-top: 2px solid #fbbf24;
        border-right: 2px solid #fbbf24;
        translate: 0 -50%;
        rotate: 45deg;
    }

    /* ── Genres ──────────────────────────────────────────────────── */
    .bubble {
        position: absolute;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        border-radius: 9999px;
        color: white;
        text-shadow: 0 1px 6px rgb(0 0 0 / 0.35);
        box-shadow:
            inset 0 -12px 30px rgb(0 0 0 / 0.25),
            inset 0 10px 24px rgb(255 255 255 / 0.25),
            0 20px 40px -12px rgb(0 0 0 / 0.6);
    }

    /* ── Rhythm ──────────────────────────────────────────────────── */
    .clock-arc {
        stroke-dasharray: 1;
        stroke-dashoffset: 1;
        animation: draw 1100ms ease-out 300ms both;
    }
    .stat-tile {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        border-radius: 1rem;
        padding: 0.9rem 1rem;
        background: rgb(255 255 255 / 0.1);
        border: 1px solid rgb(255 255 255 / 0.14);
        backdrop-filter: blur(10px);
    }
    .stat-fire {
        background: linear-gradient(135deg, rgb(249 115 22 / 0.35), rgb(236 72 153 / 0.25));
    }
    .stat-label {
        font-size: 0.68rem;
        font-weight: 800;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: rgb(255 255 255 / 0.65);
    }
    .stat-value {
        font-size: 1.15rem;
        font-weight: 900;
        line-height: 1.15;
    }

    /* ── Outro ───────────────────────────────────────────────────── */
    .collage {
        position: absolute;
        inset: -20% -30%;
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 0.75rem;
        rotate: -14deg;
        opacity: 0.38;
        mask-image: linear-gradient(to bottom, black 20%, transparent 75%);
        -webkit-mask-image: linear-gradient(to bottom, black 20%, transparent 75%);
    }
    .collage img {
        width: 100%;
        aspect-ratio: 2 / 3;
        object-fit: cover;
        border-radius: 0.6rem;
        background: rgb(255 255 255 / 0.1);
        animation: rise 800ms ease both;
        animation-delay: var(--d, 0ms);
    }
    .hero-outro {
        font-size: clamp(2.75rem, 12vw, 3.75rem);
        font-weight: 900;
        line-height: 0.95;
        letter-spacing: -0.03em;
        background: linear-gradient(120deg, #fff 30%, #fbcfe8 70%, #fdba74);
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
    }

    .cta {
        background: white;
        color: #111827;
    }
    .cta:hover {
        background: rgb(255 255 255 / 0.9);
        color: #111827;
    }

    /* ── Navigation ──────────────────────────────────────────────── */
    .nav-btn {
        display: grid;
        place-items: center;
        width: 3rem;
        height: 3rem;
        border-radius: 9999px;
        color: white;
        transition:
            background-color 150ms,
            opacity 150ms,
            scale 150ms;
    }
    .nav-btn:hover:not(:disabled) {
        background: rgb(255 255 255 / 0.12);
    }
    .nav-btn:disabled {
        opacity: 0.25;
    }
    .nav-next:not(:disabled) {
        background: rgb(255 255 255 / 0.18);
        border: 1px solid rgb(255 255 255 / 0.25);
    }
    .nav-more {
        animation: nudge 1.6s ease-in-out infinite;
    }
    @keyframes nudge {
        0%,
        60%,
        100% {
            translate: 0 0;
        }
        30% {
            translate: 0 4px;
        }
    }
    .scroll-fade {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 4.5rem;
        pointer-events: none;
        background: linear-gradient(to bottom, transparent, rgb(8 10 22 / 0.85));
        opacity: 0;
        transition: opacity 250ms ease;
    }
    .scroll-fade-on {
        opacity: 1;
    }
    .nav-next:active:not(:disabled) {
        scale: 0.94;
    }

    /* ── Reduced motion: everything lands in place ───────────────── */
    .still :global(*),
    .still :global(*::before),
    .still :global(*::after) {
        animation: none !important;
        transition: none !important;
    }
    .still .road-line,
    .still .clock-arc {
        stroke-dashoffset: 0;
    }
</style>

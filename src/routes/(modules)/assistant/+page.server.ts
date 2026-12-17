// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `/assistant` is retired: the assistant is the modal on the homepage. Old
 * links and bookmarks land there and the homepage opens it (`?assistant=1`,
 * plus `ask` when the link carried a question: not `q`, which opens the
 * search overlay). The root layout's sign-in gate
 * still runs first. Someone without the assistant (feature off, age-restricted
 * profile) simply sees the homepage: it opens nothing for them.
 */

import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { appPath } from '$lib/shared/api-urls.js';

export const load: PageServerLoad = ({ url }) => {
    const target = new URLSearchParams({ assistant: '1' });
    const question = url.searchParams.get('q');
    if (question) target.set('ask', question);
    throw redirect(307, appPath(`/?${target.toString()}`));
};

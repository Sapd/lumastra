// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { config } from '$lib/server/config.js';
import { localsIsAdmin } from '$lib/server/auth/locals-admin.js';
import { appPath } from '$lib/shared/api-urls.js';

/**
 * Admin → Library → Language report. The /admin layout load does not protect this
 * load, so the page checks full admin and FEATURE_ARR_ADMIN_TOOLS itself. The
 * report is fetched by the page from GET /api/admin/language-report, which checks both
 * again.
 */
export const load: PageServerLoad = ({ locals }) => {
    if (!localsIsAdmin(locals)) redirect(303, appPath('/'));
    if (!config.FEATURE_ARR_ADMIN_TOOLS) error(404, 'Not found');
    return {};
};

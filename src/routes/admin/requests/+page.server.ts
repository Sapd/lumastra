// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { config } from '$lib/server/config.js';
import { localsIsAdmin } from '$lib/server/auth/locals-admin.js';
import { appPath } from '$lib/shared/api-urls.js';

/**
 * Admin → Requests. The /admin layout load does not protect this load (page and
 * layout loads run side by side, and `__data.json` skips the layout), so the page
 * checks full admin and FEATURE_ARR_ADMIN_TOOLS itself. The list is fetched by the
 * page from GET /api/admin/arr-requests, which checks both again.
 */
export const load: PageServerLoad = ({ locals }) => {
    if (!localsIsAdmin(locals)) redirect(303, appPath('/'));
    if (!config.FEATURE_ARR_ADMIN_TOOLS) error(404, 'Not found');
    return {};
};

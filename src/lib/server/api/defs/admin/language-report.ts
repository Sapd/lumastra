// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * defs/admin/language-report.ts
 *
 * GET /api/admin/language-report?kind=&type=&offset=&limit=[&refresh=1]
 *
 * Admin-only, read-only: titles whose files lack a wanted audio language or a
 * subtitle in a wanted subtitle language, for Admin → Library → Language report.
 *
 * Auth: admin (the principal's verdict; moderators are not admins).
 * Gate: FEATURE_ARR_ADMIN_TOOLS; 404 when it is off.
 * Surface: internal-only.
 */

import { z } from 'zod';
import { json } from '@sveltejs/kit';
import { defineEndpoint } from '$lib/server/api/define.js';
import { ApiProblem } from '$lib/server/api/problem.js';
import { config } from '$lib/server/config.js';
import { localsIsAdmin } from '$lib/server/auth/locals-admin.js';
import { loadLanguageReport } from '$lib/server/services/arr-admin-language-report.service.js';
import { Logger } from '$lib/server/utils/logger.js';
import {
    LANGUAGE_REPORT_DEFAULT_LIMIT,
    LANGUAGE_REPORT_MAX_LIMIT,
    LanguageReportKindSchema,
    LanguageReportResponseSchema,
    LanguageReportTypeSchema,
} from '$lib/schemas/admin-language-report.js';

const logger = Logger.for('LanguageReport');

const LanguageReportQuery = z.object({
    refresh: z.literal('1').optional(),
    kind: LanguageReportKindSchema.default('both'),
    type: LanguageReportTypeSchema.default('all'),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
    limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(LANGUAGE_REPORT_MAX_LIMIT)
        .default(LANGUAGE_REPORT_DEFAULT_LIMIT),
});

export const def = defineEndpoint({
    auth: { kind: 'admin' },
    visibility: 'internal',
    request: { query: LanguageReportQuery },
    handlers: {
        GET: async (event, ctx) => {
            if (!localsIsAdmin(event.locals)) return ApiProblem.forbidden();
            if (!config.FEATURE_ARR_ADMIN_TOOLS) return ApiProblem.notFound();

            let report;
            try {
                const { refresh, ...filters } = ctx.input!.query;
                report = await loadLanguageReport({ ...filters, force: refresh === '1' });
            } catch (error) {
                logger.error('language report failed', {
                    error: error instanceof Error ? error.name : 'unknown',
                });
                return ApiProblem.internalError();
            }
            const parsed = LanguageReportResponseSchema.safeParse(report);
            if (!parsed.success) {
                logger.error('language report failed validation', {
                    issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
                });
                return ApiProblem.internalError();
            }
            return json(parsed.data, { headers: { 'Cache-Control': 'private, no-store' } });
        },
    },
});

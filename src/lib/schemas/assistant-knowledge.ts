// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * "What the assistant knows about me": GET / PATCH / DELETE /api/me/assistant-knowledge.
 * Self-scoped by the session; no id parameter exists anywhere in this contract.
 */
import { z } from 'zod';

/** Section keys, in prompt order (mirrors `DOSSIER_SECTION_KEYS` on the server). */
export const AssistantKnowledgeSectionKeySchema = z.enum([
    'narrative',
    'profile',
    'likes',
    'open_series',
    'recently_finished',
    'music',
    'live_tv',
    'dropped',
    'rewatches',
    'movies',
    'watchlist',
    'favourites',
    'muted_series',
    'alerts_on',
    'hidden_continue',
]);

export const AssistantKnowledgeResponseSchema = z.object({
    /** The user's own switch: false means the assistant reads none of this. */
    enabled: z.boolean(),
    /** FEATURE_ASSISTANT_DOSSIER is on and this user may use the assistant. */
    featureOn: z.boolean(),
    sections: z.array(
        z.object({
            key: AssistantKnowledgeSectionKeySchema,
            title: z.string(),
            lines: z.array(z.object({ key: z.string(), text: z.string() })),
        }),
    ),
    /** Stable ids of the data the facts come from; the page translates them. */
    sources: z.array(z.string()),
});
export type AssistantKnowledgeResponse = z.infer<typeof AssistantKnowledgeResponseSchema>;

/** A stable line key: `<section>:<id>`, e.g. `likes:<mediaId>`. */
const ItemKeySchema = z
    .string()
    .max(200)
    .regex(/^[a-z_]+:[A-Za-z0-9:_-]+$/);

export const AssistantKnowledgePatchSchema = z
    .object({
        enabled: z.boolean().optional(),
        hideSection: AssistantKnowledgeSectionKeySchema.optional(),
        hideItem: ItemKeySchema.optional(),
        restoreAll: z.literal(true).optional(),
        /** Delete the written profile note; the next large build writes a new one. */
        regenerateNarrative: z.literal(true).optional(),
    })
    .refine(
        (b) =>
            b.enabled !== undefined ||
            b.hideSection !== undefined ||
            b.hideItem !== undefined ||
            b.restoreAll !== undefined ||
            b.regenerateNarrative !== undefined,
        { message: 'At least one field is required' },
    );
export type AssistantKnowledgePatch = z.infer<typeof AssistantKnowledgePatchSchema>;

export const AssistantKnowledgeForgetQuerySchema = z.object({
    chatHistory: z
        .enum(['true', 'false'])
        .optional()
        .transform((v) => v === 'true'),
});

export const AssistantKnowledgeForgetResponseSchema = z.object({
    forgotten: z.literal(true),
    chatHistoryDeleted: z.boolean(),
});
export type AssistantKnowledgeForgetResponse = z.infer<
    typeof AssistantKnowledgeForgetResponseSchema
>;

// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

import type postgres from 'postgres';

/** Whether the user dismissed the year-in-review popup for this year. */
export async function isYearInReviewDismissed(
    sql: postgres.Sql,
    userId: string,
    year: number,
): Promise<boolean> {
    const rows = await sql<{ dismissed: boolean }[]>`
        SELECT EXISTS (
            SELECT 1 FROM user_year_in_review_dismissals
             WHERE user_id = ${userId}::uuid AND year = ${year}
        ) AS dismissed
    `;
    return rows[0]?.dismissed === true;
}

/** Record "Don't show again" for this year. Idempotent. */
export async function dismissYearInReview(
    sql: postgres.Sql,
    userId: string,
    year: number,
): Promise<void> {
    await sql`
        INSERT INTO user_year_in_review_dismissals (user_id, year)
        VALUES (${userId}::uuid, ${year})
        ON CONFLICT (user_id, year) DO NOTHING
    `;
}

import { contentPostsTable } from "@workspace/db/schema";
import { sql, type SQL } from "drizzle-orm";

/** `set({ comments: appendComment(c) })`: appends in the database, so a comment written meanwhile is never lost. */
export function appendComment(comment: Record<string, unknown>): SQL {
  return sql`(COALESCE(${contentPostsTable.comments}::jsonb, '[]'::jsonb) || ${JSON.stringify([comment])}::jsonb)::json`;
}

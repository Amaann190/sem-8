import { db } from "@workspace/db";
import { leadsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { createError } from "../middleware/errorHandler";
import { canManageEnabledSection } from "../middleware/auth";
import { isValidUUID } from "./validation";

/** True when the caller can work with every lead (sales workspace manager). */
export function canManageSalesWorkspace(req: any): boolean {
  return canManageEnabledSection(req.userSystemRole, "sales", req.userConfiguredModules);
}

/**
 * Loads a lead and verifies the caller may touch it: workspace managers can access all leads,
 * everyone else only the leads they created. Missing and foreign leads are both 404 so ids
 * cannot be probed.
 */
export async function loadAccessibleLead(req: any, leadId: string) {
  if (!isValidUUID(leadId)) throw createError("Invalid lead ID format", 400);
  const [lead] = await db.select().from(leadsTable).where(eq(leadsTable.id, leadId));
  if (!lead) throw createError("Lead not found", 404);
  if (!canManageSalesWorkspace(req) && lead.createdBy !== req.userId) {
    throw createError("Lead not found", 404);
  }
  return lead;
}

// Columns a client may never set on a lead. convertedClientId is written only by the conversion: clearing it would let a
// lead be converted a second time.
export const PROTECTED_LEAD_FIELDS = ["id", "createdBy", "updatedBy", "createdAt", "updatedAt", "deletedAt", "stageChangedAt", "convertedClientId"] as const;

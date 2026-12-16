import { db } from "@workspace/db";
import { clientsTable, projectsTable } from "@workspace/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { createError } from "../middleware/errorHandler";
import { isManagerRole } from "../middleware/auth";
import { canManageModuleSection, hasConfiguredModule } from "../middleware/moduleAccess";
import { isValidUUID } from "./validation";

/** True when the caller may work with every client (manager, delegated admin, client/finance module, viewAllClients). */
export function canViewAllClients(req: any): boolean {
  const role = req.userSystemRole || req.userRole;
  const configuredModules = req.userConfiguredModules ?? [];
  const isManager = isManagerRole(role) || Boolean(req.userIsDelegatedAdmin);
  const hasClientModuleAccess =
    isManager || canManageModuleSection(role, "clients", configuredModules);
  const hasFinanceModuleAccess =
    canManageModuleSection(role, "finance", configuredModules) ||
    hasConfiguredModule(configuredModules, "invoices") ||
    hasConfiguredModule(configuredModules, "quotations") ||
    hasConfiguredModule(configuredModules, "purchaseOrders") ||
    hasConfiguredModule(configuredModules, "purchase_orders") ||
    hasConfiguredModule(configuredModules, "finance");
  return hasClientModuleAccess || hasFinanceModuleAccess || Boolean(req.userViewAllClients) || isManager;
}

/**
 * Per-client authorisation. Callers who cannot see every client may only touch clients they are
 * assigned to, or whose project is assigned to them. Throws 400/404/403 otherwise.
 */
export async function assertClientAccess(req: any, clientId: string): Promise<void> {
  if (!isValidUUID(clientId)) throw createError("Invalid client ID format", 400);
  const [client] = await db
    .select({ id: clientsTable.id, assignedTo: clientsTable.assignedTo })
    .from(clientsTable)
    .where(and(eq(clientsTable.id, clientId), isNull(clientsTable.deletedAt)));
  if (!client) throw createError("Client not found", 404);
  if (canViewAllClients(req)) return;

  const userId = req.userId;
  if (userId && client.assignedTo === userId) return;
  const [assigned] = userId
    ? await db
        .select({ id: projectsTable.id })
        .from(projectsTable)
        .where(and(eq(projectsTable.clientId, clientId), eq(projectsTable.assignedTo, userId)))
        .limit(1)
    : [];
  if (!assigned) throw createError("Forbidden: You are not assigned to this client", 403);
}

/** Client ids the caller may see, or null when they may see all of them. */
export async function accessibleClientIds(req: any): Promise<string[] | null> {
  if (canViewAllClients(req)) return null;
  const userId = req.userId;
  if (!userId) return [];
  const own = await db.select({ id: clientsTable.id }).from(clientsTable).where(and(eq(clientsTable.assignedTo, userId), isNull(clientsTable.deletedAt)));
  const viaProjects = await db
    .select({ clientId: projectsTable.clientId })
    .from(projectsTable)
    .where(eq(projectsTable.assignedTo, userId));
  return [...new Set([...own.map((c) => c.id), ...viaProjects.map((p) => p.clientId).filter((id): id is string => Boolean(id))])];
}

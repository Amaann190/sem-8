import * as express from "express";

declare module "express-serve-static-core" {
  interface Request {
    params: Record<string, string>;

    // Set by requireAuth (middleware/auth.ts) from the user's row.
    userId?: string;
    userSystemRole?: string;
    userRoleText?: string;
    userConfiguredModules?: string[] | null;

    // Set by requirePermission and requireAnyPermission; requireRole sets the first and the last one.
    userRole?: "ADMIN" | "EMPLOYEE";
    userPermissions?: Set<string>;
    userAllowedModules?: string[];
    userPortalMode?: string;
    userViewAllClients?: boolean;
    userIsDelegatedAdmin?: boolean;
  }
}

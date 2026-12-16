import { pgTable, text, timestamp, primaryKey, boolean, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";

export const rolesTable = pgTable("roles", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: text("name").notNull().unique(),
  description: text("description"),
  isSystem: boolean("is_system").notNull().default(false),
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const permissionsTable = pgTable("permissions", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: text("name").notNull(),
  code: text("code").notNull().unique(), // e.g. "invoices.create", "users.manage"
  module: text("module").notNull().default("general"),
  action: text("action").notNull().default("view"),
  description: text("description"),
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const rolePermissionsTable = pgTable("role_permissions", {
  roleId: text("role_id").notNull().references(() => rolesTable.id, { onDelete: "cascade" }),
  permissionId: text("permission_id").notNull().references(() => permissionsTable.id, { onDelete: "cascade" }),
  scope: text("scope").notNull().default("ORG"), // OWN | ASSIGNED | TEAM | DEPARTMENT | PROJECT | ORG
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
}, (table) => {
  return {
    pk: primaryKey({ columns: [table.roleId, table.permissionId] }),
    permissionIdx: index("role_permissions_permission_id_idx").on(table.permissionId),
  };
});

export const userRolesTable = pgTable("user_roles", {
  userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  roleId: text("role_id").notNull().references(() => rolesTable.id, { onDelete: "cascade" }),
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
}, (table) => {
  return {
    pk: primaryKey({ columns: [table.userId, table.roleId] }),
    roleIdx: index("user_roles_role_id_idx").on(table.roleId),
  };
});

export const userPermissionOverridesTable = pgTable("user_permission_overrides", {
  userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  permissionId: text("permission_id").notNull().references(() => permissionsTable.id, { onDelete: "cascade" }),
  scope: text("scope").notNull().default("ORG"),
  effect: text("effect").notNull().default("ALLOW"), // ALLOW | DENY
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
}, (table) => ({
  pk: primaryKey({ columns: [table.userId, table.permissionId] }),
  permissionIdx: index("user_permission_overrides_permission_id_idx").on(table.permissionId),
}));

export const insertRoleSchema = createInsertSchema(rolesTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPermissionSchema = createInsertSchema(permissionsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertRolePermissionSchema = createInsertSchema(rolePermissionsTable);
export const insertUserRoleSchema = createInsertSchema(userRolesTable);
export const insertUserPermissionOverrideSchema = createInsertSchema(userPermissionOverridesTable);

export type Role = typeof rolesTable.$inferSelect;
export type Permission = typeof permissionsTable.$inferSelect;
export type RolePermission = typeof rolePermissionsTable.$inferSelect;
export type UserRole = typeof userRolesTable.$inferSelect;
export type UserPermissionOverride = typeof userPermissionOverridesTable.$inferSelect;

import { db } from "@workspace/db";
import { notifications, users } from "@workspace/db/schema";
import { eq, and, sql, inArray, isNull } from "drizzle-orm";
import { getModulePermissions, isManagerRole } from "@workspace/permissions";
import { logger, notificationLogger } from "../lib/logger";

export interface CreateNotificationParams {
  userId: string;
  senderId?: string | null;
  title: string;
  message: string;
  type?: string; // e.g., "TASK", "PROJECT", "MEETING", "LEAVE", "ANNOUNCEMENT", "SYSTEM"
  priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  action?: string | null;
  actionUrl?: string | null;
  referenceId?: string | null;
  referenceType?: string | null; // e.g., "TASK", "PROJECT", "MEETING", "LEAVE", "ANNOUNCEMENT"
  metadata?: Record<string, any> | null;
  createdBy?: string | null;
}

export class NotificationService {
  /**
   * Get user IDs of all active Admins and Managers
   */
  static async getAdminAndManagerUserIds(): Promise<string[]> {
    try {
      const adminUsers = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            sql`(${users.isActive} IS TRUE OR ${users.isActive} IS NULL)`,
            sql`(${users.systemRole} IN ('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNT_MANAGER') OR ${users.role} IN ('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNT_MANAGER'))`
          )
        );
      return adminUsers.map((u) => u.id);
    } catch (err) {
      logger.error({ err }, "[NotificationService] Error getting admin/manager user IDs");
      return [];
    }
  }

  /** Everyone who hears about a leave request: the usual managers, plus any other manager-class account or delegated admin that may approve leave. */
  static async getLeaveApproverIds(): Promise<string[]> {
    const ids = new Set(await this.getAdminAndManagerUserIds());
    const accounts = await db
      .select({ id: users.id, systemRole: users.systemRole, role: users.role, isDelegatedAdmin: users.isDelegatedAdmin, allowedModules: users.allowedModules })
      .from(users)
      .where(and(eq(users.isActive, true), isNull(users.deletedAt)));
    for (const u of accounts) {
      const manager = isManagerRole(u.systemRole) || isManagerRole(u.role) || Boolean(u.isDelegatedAdmin);
      if (manager && getModulePermissions(u.allowedModules, { includeManage: true }).includes("leave.approve")) ids.add(u.id);
    }
    return [...ids];
  }

  /**
   * Send notification to all active Admins and Managers
   */
  static async notifyAdminsAndManagers(
    params: Omit<CreateNotificationParams, "userId">,
    excludeUserId?: string | null
  ) {
    const adminIds = await this.getAdminAndManagerUserIds();
    const targetIds = excludeUserId
      ? adminIds.filter((id) => id !== excludeUserId)
      : adminIds;
    return await this.createNotificationsForUsers(targetIds, params);
  }

  /**
   * Create a single notification for a user
   */
  static async createNotification(params: CreateNotificationParams) {
    if (process.env.NODE_ENV === "test") {
      return { id: "test-notification-id", ...params } as any;
    }

    const {
      userId,
      senderId = null,
      title,
      message,
      type = "SYSTEM",
      priority = "LOW",
      action = null,
      actionUrl = null,
      referenceId = null,
      referenceType = null,
      metadata = null,
      createdBy = null,
    } = params;

    if (!userId || !title || !message) return null;

    try {
      const [notification] = await db
        .insert(notifications)
        .values({
          id: crypto.randomUUID(),
          userId,
          senderId: senderId || createdBy || null,
          title,
          message,
          type,
          priority,
          action,
          actionUrl,
          referenceId,
          referenceType,
          metadata: metadata || null,
          isRead: false,
          createdBy,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .returning();

      notificationLogger.info(
        { notificationId: notification.id, userId, type, title },
        "Notification created"
      );

      return notification;
    } catch (err) {
      notificationLogger.error({ err, userId }, "Notification creation failed");
      return null;
    }
  }

  /**
   * Create notifications for multiple users
   */
  static async createNotificationsForUsers(
    userIds: string[],
    params: Omit<CreateNotificationParams, "userId">
  ) {
    if (!userIds || userIds.length === 0) return [];

    const uniqueUserIds = Array.from(new Set(userIds.filter(Boolean)));
    const results = [];

    for (const uId of uniqueUserIds) {
      const created = await this.createNotification({
        ...params,
        userId: uId,
      });
      if (created) results.push(created);
    }

    return results;
  }

  /**
   * Send notification to all active users with specific role(s) or all users
   */
  static async sendBroadcast({
    title,
    message,
    type = "ANNOUNCEMENT",
    priority = "HIGH",
    targetRole = null, // null for all active users
    referenceId = null,
    referenceType = "ANNOUNCEMENT",
    createdBy = null,
  }: {
    title: string;
    message: string;
    type?: string;
    priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
    targetRole?: string | null;
    referenceId?: string | null;
    referenceType?: string | null;
    createdBy?: string | null;
  }) {
    try {
      let query = db.select({ id: users.id }).from(users).where(eq(users.isActive, true));

      const activeUsers = await query;
      let targetUserIds = activeUsers.map((u) => u.id);

      if (targetRole) {
        // filter by system role or role
        const roleUsers = await db
          .select({ id: users.id })
          .from(users)
          .where(
            and(
              eq(users.isActive, true),
              sql`(${users.systemRole} = ${targetRole} OR ${users.role} = ${targetRole})`
            )
          );
        targetUserIds = roleUsers.map((u) => u.id);
      }

      return await this.createNotificationsForUsers(targetUserIds, {
        title,
        message,
        type,
        priority,
        referenceId,
        referenceType,
        createdBy,
      });
    } catch (err) {
      logger.error({ err }, "[NotificationService] Error broadcasting notifications");
      return [];
    }
  }
}

import { pgTable, text, timestamp, json, integer, boolean, index, uniqueIndex, check, type AnyPgColumn } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { clientsTable } from "./clients";
import { usersTable } from "./users";
import { tasksTable } from "./tasks";
import { contentIdeasTable } from "./ideation";

export interface ScriptScene {
  id: string;
  sceneNo: number;
  timecode: string;
  visualDirection: string;
  spokenAudio: string;
  onScreenText: string;
}

export interface ReferenceLink {
  id: string;
  title: string;
  url: string;
  platform: "INSTAGRAM" | "YOUTUBE" | "DRIVE" | "PINTEREST" | "OTHER" | string;
  timestampNote: string;
  whatToCopy: "HOOK" | "TRANSITION" | "LIGHTING" | "EDITING_PACE" | "FULL_STYLE" | string;
}

export interface ShotListItem {
  id: string;
  shotNumber: number;
  framing: "WIDE" | "MEDIUM" | "CLOSE_UP" | "B_ROLL" | "TRANSITION" | "POV" | "DRONE" | string;
  cameraMovement: "STATIC" | "GIMBAL" | "HANDHELD" | "PAN" | string;
  description: string;
  lightingAudioNote: string;
  isCaptured: boolean;
  bestTakeNote: string;
}

export interface EquipmentPropItem {
  item: string;
  isPacked: boolean;
}

export interface AssetVersionItem {
  version: number;
  url: string;
  mediaFiles?: string[];
  uploadedBy?: string;
  uploadedByName?: string;
  note?: string;
  createdAt?: string;
  uploadedAt?: string;
}

export interface QCChecklist {
  hookChecked?: boolean;
  brandGuidelinesMatched?: boolean;
  subtitlesVerified?: boolean;
  safeZoneChecked?: boolean;
  audioBalanced?: boolean;
  ctaIncluded?: boolean;
  [key: string]: boolean | undefined;
}

export const contentPostsTable = pgTable("content_posts", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  platform: text("platform").default("INSTAGRAM"),
  contentType: text("content_type").default("POST"),
  status: text("status").default("IDEA"),
  caption: text("caption"),
  scheduledAt: text("scheduled_at"),
  shootDate: text("shoot_date"),
  taskDueDate: text("task_due_date"),
  clientId: text("client_id").references(() => clientsTable.id, { onDelete: "cascade" }),
  referenceUrl: text("reference_url"),
  assetsLink: text("assets_link"),
  description: text("description"),
  script: text("script"),
  ideation: text("ideation"),
  format: text("format"),
  needsRevision: text("needs_revision").default("false"),
  referenceLinks: json("reference_links").$type<ReferenceLink[]>().default([]),
  customProperties: json("custom_properties").$type<{ key: string; value: string }[]>(),
  comments: json("comments").$type<{ id: string; userId: string | null; comment: string; timestampSec?: number | null; frameCoordX?: number | null; frameCoordY?: number | null; version?: number | null; createdAt: string }[]>(),
  title: text("title"),
  approvalStatus: text("approval_status").default("PENDING"),
  approvedBy: text("approved_by").references(() => usersTable.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  rejectionNote: text("rejection_note"),
  mediaUrls: json("media_urls").$type<string[]>(),
  assigneeId: text("assignee_id").references(() => usersTable.id, { onDelete: "set null" }),
  linkedTaskId: text("linked_task_id").references(() => tasksTable.id, { onDelete: "set null" }),
  assetVersions: json("asset_versions").$type<AssetVersionItem[]>().default([]),

  // Multi-Role Handoff & Coordination
  ideationAssignedTo: text("ideation_assigned_to").references(() => usersTable.id, { onDelete: "set null" }),
  videographerId: text("videographer_id").references(() => usersTable.id, { onDelete: "set null" }),
  editorId: text("editor_id").references(() => usersTable.id, { onDelete: "set null" }),
  approverId: text("approver_id").references(() => usersTable.id, { onDelete: "set null" }),
  currentOwnerId: text("current_owner_id").references(() => usersTable.id, { onDelete: "set null" }),

  // Ideation, Script & On-Set Reference Pack
  conceptHook: text("concept_hook"),
  scriptBody: text("script_body"),
  scriptScenes: json("script_scenes").$type<ScriptScene[]>().default([]),
  trendingAudioUrl: text("trending_audio_url"),
  shotList: json("shot_list").$type<ShotListItem[]>().default([]) ,
  shootLocation: text("shoot_location"),
  shootTimeSlot: text("shoot_time_slot"),
  shootEquipmentProps: json("shoot_equipment_props").$type<EquipmentPropItem[]>().default([]),

  // Production Handoff & Versioning
  rawFootageUrl: text("raw_footage_url"),
  shootCompletedAt: timestamp("shoot_completed_at", { withTimezone: true }),
  videographerNotes: text("videographer_notes"),
  mediaFiles: json("media_files").$type<string[]>().default([]),
  coverImageUrl: text("cover_image_url"),
  qcChecklist: json("qc_checklist").$type<QCChecklist>().default({}),
  internalApprovalStatus: text("internal_approval_status").default("PENDING"),
  internalApprovedBy: text("internal_approved_by").references(() => usersTable.id, { onDelete: "set null" }),
  internalApprovedAt: timestamp("internal_approved_at", { withTimezone: true }),
  isFastTrack: text("is_fast_track").default("false"),

  // Phase 3: Separate Approval, Upload, Publishing & Verification Lifecycle
  ideaId: text("idea_id").references((): AnyPgColumn => contentIdeasTable.id, { onDelete: "set null" }),
  copywriterId: text("copywriter_id").references(() => usersTable.id, { onDelete: "set null" }),
  designerId: text("designer_id").references(() => usersTable.id, { onDelete: "set null" }),
  publisherId: text("publisher_id").references(() => usersTable.id, { onDelete: "set null" }),
  clientApprovalStatus: text("client_approval_status").default("NOT_REQUIRED"), // NOT_REQUIRED | PENDING | APPROVED | CHANGES_REQUESTED | REJECTED
  clientApprovedBy: text("client_approved_by").references(() => usersTable.id, { onDelete: "set null" }),
  clientApprovedAt: timestamp("client_approved_at", { withTimezone: true }),
  finalUploadStatus: text("final_upload_status").default("PENDING"), // PENDING | UPLOADED
  finalFileName: text("final_file_name"),
  finalFileType: text("final_file_type"),
  finalFileVersion: text("final_file_version"),
  finalUploadedBy: text("final_uploaded_by").references(() => usersTable.id, { onDelete: "set null" }),
  finalUploadedAt: timestamp("final_uploaded_at", { withTimezone: true }),
  finalStorageLocation: text("final_storage_location"),
  publishingStatus: text("publishing_status").default("NOT_ASSIGNED"), // NOT_ASSIGNED | ASSIGNED | SCHEDULED | PUBLISHED | FAILED
  publishedPlatform: text("published_platform"),
  publishedAccount: text("published_account"),
  publishedUrl: text("published_url"),
  platformPostId: text("platform_post_id"),
  publicationProofUrl: text("publication_proof_url"),
  publishedBy: text("published_by").references(() => usersTable.id, { onDelete: "set null" }),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  verificationStatus: text("verification_status").default("UNVERIFIED"), // UNVERIFIED | EMPLOYEE_REPORTED | SYSTEM_VERIFIED
  verifiedBy: text("verified_by").references(() => usersTable.id, { onDelete: "set null" }),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  version: integer("version").notNull().default(1),

  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
}, (table) => [
  index("content_posts_client_id_idx").on(table.clientId),
  index("content_posts_status_idx").on(table.status),
  index("content_posts_scheduled_at_idx").on(table.scheduledAt),
  index("content_posts_current_owner_idx").on(table.currentOwnerId),
  index("content_posts_internal_approval_idx").on(table.internalApprovalStatus),
  index("content_posts_assignee_id_idx").on(table.assigneeId),
  index("content_posts_approved_by_idx").on(table.approvedBy),
  index("content_posts_approver_id_idx").on(table.approverId),
  index("content_posts_videographer_id_idx").on(table.videographerId),
  index("content_posts_editor_id_idx").on(table.editorId),
  index("content_posts_ideation_assigned_to_idx").on(table.ideationAssignedTo),
  index("content_posts_copywriter_id_idx").on(table.copywriterId),
  index("content_posts_designer_id_idx").on(table.designerId),
  index("content_posts_publisher_id_idx").on(table.publisherId),
  index("content_posts_linked_task_id_idx").on(table.linkedTaskId),
  index("content_posts_idea_id_idx").on(table.ideaId),
  index("content_posts_publishing_status_idx").on(table.publishingStatus),
  index("content_posts_shoot_date_idx").on(table.shootDate),
  // D-22: the text booleans only ever hold "true" or "false".
  check("content_posts_needs_revision_bool", sql`${table.needsRevision} IS NULL OR ${table.needsRevision} IN ('true', 'false')`),
  check("content_posts_is_fast_track_bool", sql`${table.isFastTrack} IS NULL OR ${table.isFastTrack} IN ('true', 'false')`),
]);

export const insertContentPostSchema = createInsertSchema(contentPostsTable).omit({ id: true, createdAt: true });
export type InsertContentPost = z.infer<typeof insertContentPostSchema>;
export type ContentPost = typeof contentPostsTable.$inferSelect;

export const clientCalendarSharesTable = pgTable("client_calendar_shares", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  clientId: text("client_id")
    .notNull()
    .references(() => clientsTable.id, { onDelete: "cascade" }),
  shareToken: text("share_token").notNull().unique(),
  label: text("label"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  isRevoked: text("is_revoked").default("false"),
}, (table) => [
  index("client_calendar_shares_client_id_idx").on(table.clientId),
  check("client_calendar_shares_is_revoked_bool", sql`${table.isRevoked} IS NULL OR ${table.isRevoked} IN ('true', 'false')`),
]);

export const insertClientCalendarShareSchema = createInsertSchema(clientCalendarSharesTable).omit({ id: true, createdAt: true });
export type InsertClientCalendarShare = z.infer<typeof insertClientCalendarShareSchema>;
export type ClientCalendarShare = typeof clientCalendarSharesTable.$inferSelect;

export const clientSocialAccountsTable = pgTable("client_social_accounts", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  clientId: text("client_id")
    .notNull()
    .references(() => clientsTable.id, { onDelete: "cascade" }),
  platform: text("platform").notNull(),
  handle: text("handle"),
  pageId: text("page_id"),
  profileUrl: text("profile_url"),
  accessToken: text("access_token"),
  isActive: text("is_active").default("true"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("client_social_accounts_client_id_idx").on(table.clientId),
  check("client_social_accounts_is_active_bool", sql`${table.isActive} IS NULL OR ${table.isActive} IN ('true', 'false')`),
]);

export const insertClientSocialAccountSchema = createInsertSchema(clientSocialAccountsTable).omit({ id: true, createdAt: true });
export type InsertClientSocialAccount = z.infer<typeof insertClientSocialAccountSchema>;
export type ClientSocialAccount = typeof clientSocialAccountsTable.$inferSelect;

export const creativeVersionsTable = pgTable("creative_versions", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  contentPostId: text("content_post_id").notNull().references(() => contentPostsTable.id, { onDelete: "cascade" }),
  versionNumber: integer("version_number").notNull().default(1),
  stage: text("stage").notNull().default("DRAFT"), // DRAFT | REVISED | FINAL | EXPORTED | THUMBNAIL | SOURCE | CLIENT_APPROVED
  fileUrl: text("file_url").notNull(),
  fileName: text("file_name"),
  fileType: text("file_type"),
  thumbnailUrl: text("thumbnail_url"),
  sourceFileUrl: text("source_file_url"),
  uploadedBy: text("uploaded_by").references(() => usersTable.id, { onDelete: "set null" }),
  note: text("note"),
  approvalStatus: text("approval_status").notNull().default("PENDING"), // PENDING | APPROVED | CHANGES_REQUESTED | INVALIDATED
  isInvalidated: boolean("is_invalidated").notNull().default(false),
  invalidatedReason: text("invalidated_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("creative_versions_post_idx").on(table.contentPostId),
  index("creative_versions_uploaded_by_idx").on(table.uploadedBy),
  uniqueIndex("creative_versions_post_version_unique").on(table.contentPostId, table.versionNumber),
]);

export const creativeFileCommentsTable = pgTable("creative_file_comments", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  versionId: text("version_id").notNull().references(() => creativeVersionsTable.id, { onDelete: "cascade" }),
  contentPostId: text("content_post_id").notNull().references(() => contentPostsTable.id, { onDelete: "cascade" }),
  userId: text("user_id").references(() => usersTable.id, { onDelete: "set null" }),
  comment: text("comment").notNull(),
  timestampSec: integer("timestamp_sec"),
  coordX: integer("coord_x"),
  coordY: integer("coord_y"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("creative_file_comments_version_idx").on(table.versionId),
  index("creative_file_comments_post_idx").on(table.contentPostId),
  index("creative_file_comments_user_idx").on(table.userId),
]);

export type CreativeVersion = typeof creativeVersionsTable.$inferSelect;
export type CreativeFileComment = typeof creativeFileCommentsTable.$inferSelect;

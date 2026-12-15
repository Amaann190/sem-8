import { describe, expect, it, afterAll } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { db } from "@workspace/db";
import {
  tasksTable,
  taskEventsTable,
  usersTable,
  dailyOpsReportsTable,
  dailyOpsRecipientsTable,
  dailyOpsDeliveryLogsTable,
  schedulerLocksTable,
} from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { getTestAdmin } from "../test-helper";
import { signToken } from "../../artifacts/api-server/src/lib/jwt";
import {
  calculateDailyOpsData,
  generateAndSaveDailySnapshot,
  resolveZonedDateTime,
} from "../../artifacts/api-server/src/services/dailyOpsReportService";
import { deliverDailyOpsReport } from "../../artifacts/api-server/src/services/dailyOpsDeliveryService";
import { runScheduledDailyOpsTick } from "../../artifacts/api-server/src/services/dailyOpsScheduler";

describe("Automated Daily Operations Reporting — Full Specification Suite", () => {
  const createdTaskIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdReportIds: string[] = [];
  const createdRecipientIds: string[] = [];

  afterAll(async () => {
    for (const id of createdReportIds) {
      await db.delete(dailyOpsDeliveryLogsTable).where(eq(dailyOpsDeliveryLogsTable.reportId, id)).catch(() => {});
      await db.delete(dailyOpsReportsTable).where(eq(dailyOpsReportsTable.id, id)).catch(() => {});
    }
    for (const id of createdRecipientIds) {
      await db.delete(dailyOpsRecipientsTable).where(eq(dailyOpsRecipientsTable.id, id)).catch(() => {});
    }
    for (const id of createdTaskIds) {
      await db.delete(taskEventsTable).where(eq(taskEventsTable.taskId, id)).catch(() => {});
      await db.delete(tasksTable).where(eq(tasksTable.id, id)).catch(() => {});
    }
    for (const id of createdUserIds) {
      await db.delete(usersTable).where(eq(usersTable.id, id)).catch(() => {});
    }
    await db.delete(schedulerLocksTable).where(eq(schedulerLocksTable.lockName, "daily_ops_7pm_report")).catch(() => {});
  });

  it("enforces RBAC: blocks regular EMPLOYEE from accessing management daily ops reports", async () => {
    const [emp] = await db
      .insert(usersTable)
      .values({
        name: "Test Employee DailyOps",
        email: `emp-daily-${Date.now()}@test.local`,
        passwordHash: "hash",
        role: "EMPLOYEE",
        systemRole: "EMPLOYEE",
      })
      .returning();
    createdUserIds.push(emp.id);
    const empToken = signToken(emp.id);

    const res = await request(app)
      .get("/api/daily-ops/live")
      .set("Authorization", `Bearer ${empToken}`);
    expect(res.status).toBe(403);
  }, 60000);

  it("accurately calculates all daily metrics, attribution, cutoffs, timezones, and snapshot immutability", async () => {
    const admin = await getTestAdmin();

    // Create two employees (empA works & completes, empB has no assigned tasks)
    const [empA] = await db
      .insert(usersTable)
      .values({
        name: "Emp A Completer",
        email: `empa-${Date.now()}@test.local`,
        passwordHash: "hash",
        role: "EMPLOYEE",
        systemRole: "EMPLOYEE",
      })
      .returning();
    const [empB] = await db
      .insert(usersTable)
      .values({
        name: "Emp B Idle",
        email: `empb-${Date.now()}@test.local`,
        passwordHash: "hash",
        role: "EMPLOYEE",
        systemRole: "EMPLOYEE",
      })
      .returning();
    createdUserIds.push(empA.id, empB.id);

    // Use a fixed isolated reporting date far in the past (2026-01-15) so existing DB tasks don't pollute today's events
    const testDate = "2026-01-15";
    await db.delete(dailyOpsReportsTable).where(eq(dailyOpsReportsTable.reportingDate, testDate));
    await db.delete(dailyOpsReportsTable).where(eq(dailyOpsReportsTable.reportingDate, "2026-02-10"));
    await db.delete(dailyOpsReportsTable).where(eq(dailyOpsReportsTable.reportingDate, "2026-02-11"));
    const cutoffUtc = resolveZonedDateTime(testDate, "19:00", "Asia/Kolkata");
    const todayMorningUtc = resolveZonedDateTime(testDate, "11:00", "Asia/Kolkata");
    const todayAfternoonUtc = resolveZonedDateTime(testDate, "15:00", "Asia/Kolkata");
    const yesterdayUtc = resolveZonedDateTime("2026-01-14", "16:00", "Asia/Kolkata");
    const afterCutoffUtc = resolveZonedDateTime(testDate, "20:30", "Asia/Kolkata");
    const beforeCutoffUtc = resolveZonedDateTime(testDate, "17:00", "Asia/Kolkata");

    // 1. Task completed today (assigned to admin, completed by empA -> tests attribution distinction + duplicate event dedupe)
    const [tCompletedToday] = await db
      .insert(tasksTable)
      .values({ title: "T1 Completed Today", status: "DONE", assigneeId: admin.id })
      .returning();
    // 2. Task completed yesterday (must NOT count as completed today)
    const [tCompletedYesterday] = await db
      .insert(tasksTable)
      .values({ title: "T2 Completed Yesterday", status: "DONE", assigneeId: empA.id })
      .returning();
    // 3. Task completed and reopened same day (must NOT count as completed)
    const [tReopened] = await db
      .insert(tasksTable)
      .values({ title: "T3 Reopened Today", status: "IN_PROGRESS", assigneeId: empA.id })
      .returning();
    // 4. Task overdue before cutoff
    const [tOverdueBefore] = await db
      .insert(tasksTable)
      .values({ title: "T4 Overdue Before Cutoff", status: "TODO", assigneeId: empA.id, dueDate: beforeCutoffUtc })
      .returning();
    // 5. Task due after cutoff (NOT overdue at cutoff)
    const [tDueAfter] = await db
      .insert(tasksTable)
      .values({ title: "T5 Due After Cutoff", status: "TODO", assigneeId: empA.id, dueDate: afterCutoffUtc })
      .returning();
    // 6. Task missing owner + missing history
    const [tUnassignedNoHistory] = await db
      .insert(tasksTable)
      .values({ title: "T6 Unassigned No History", status: "TODO", assigneeId: null })
      .returning();
    // 7. Task awaiting approval & reassigned
    const [tApproval] = await db
      .insert(tasksTable)
      .values({ title: "T7 Awaiting Approval", status: "IN_REVIEW", approvalStatus: "PENDING", assigneeId: empA.id })
      .returning();

    createdTaskIds.push(
      tCompletedToday.id,
      tCompletedYesterday.id,
      tReopened.id,
      tOverdueBefore.id,
      tDueAfter.id,
      tUnassignedNoHistory.id,
      tApproval.id
    );

    // Insert deterministic task_events
    await db.insert(taskEventsTable).values([
      // T1: duplicate COMPLETED events within 500ms -> deduplicated to 1, completedBy empA while assigned to admin
      {
        taskId: tCompletedToday.id,
        eventType: "COMPLETED",
        actorId: empA.id,
        completedBy: empA.id,
        fromStatus: "IN_PROGRESS",
        toStatus: "DONE",
        occurredAt: todayMorningUtc,
      },
      {
        taskId: tCompletedToday.id,
        eventType: "COMPLETED",
        actorId: empA.id,
        completedBy: empA.id,
        fromStatus: "IN_PROGRESS",
        toStatus: "DONE",
        occurredAt: new Date(todayMorningUtc.getTime() + 500),
      },
      // T2: completed yesterday
      {
        taskId: tCompletedYesterday.id,
        eventType: "COMPLETED",
        actorId: empA.id,
        completedBy: empA.id,
        fromStatus: "IN_PROGRESS",
        toStatus: "DONE",
        occurredAt: yesterdayUtc,
      },
      // T3: completed at 11:00, reopened at 15:00
      {
        taskId: tReopened.id,
        eventType: "COMPLETED",
        actorId: empA.id,
        completedBy: empA.id,
        fromStatus: "IN_PROGRESS",
        toStatus: "DONE",
        occurredAt: todayMorningUtc,
      },
      {
        taskId: tReopened.id,
        eventType: "REOPENED",
        actorId: admin.id,
        fromStatus: "DONE",
        toStatus: "IN_PROGRESS",
        occurredAt: todayAfternoonUtc,
      },
      // T7: reassigned to empA today
      {
        taskId: tApproval.id,
        eventType: "REASSIGNED",
        actorId: admin.id,
        fromAssigneeId: admin.id,
        toAssigneeId: empA.id,
        occurredAt: todayMorningUtc,
      },
    ]);

    const calc = await calculateDailyOpsData({
      reportingDate: testDate,
      cutoffTime: "19:00",
      timezone: "Asia/Kolkata",
    });

    // Only T1 counts as completed today (T2 was yesterday, T3 was reopened, T1 duplicates deduped)
    expect(calc.agencyMetrics.completedToday).toBe(1);
    expect(calc.agencyMetrics.reopenedToday).toBe(1);
    expect(calc.agencyMetrics.missingOwner).toBeGreaterThanOrEqual(1);
    expect(calc.agencyMetrics.awaitingApproval).toBeGreaterThanOrEqual(1);
    expect(calc.sourceMetadata.tasksWithoutEventHistory).toBeGreaterThanOrEqual(1);

    // Overdue check: T4 is overdue, T5 (due 20:30 IST) is NOT in overdueTaskItems
    const overdueIds = new Set(calc.agencyMetrics.overdueTaskItems.map((x: any) => x.id));
    expect(overdueIds.has(tOverdueBefore.id)).toBe(true);
    expect(overdueIds.has(tDueAfter.id)).toBe(false);

    // Attribution check: empA completed T1 (even though assigned to admin)
    const empAMetrics = calc.employeeMetrics.find((e: any) => e.employeeId === empA.id)!;
    expect(empAMetrics.completedByEmployeeToday).toBe(1);
    expect(empAMetrics.assignedTasksCompletedToday).toBe(0);
    expect(empAMetrics.assignedToday).toBe(1);

    // Employee with no assigned tasks
    const empBMetrics = calc.employeeMetrics.find((e: any) => e.employeeId === empB.id)!;
    expect(empBMetrics.totalAssigned).toBe(0);
    expect(empBMetrics.completedByEmployeeToday).toBe(0);

    // Empty working day check (far-future date with zero events)
    const emptyCalc = await calculateDailyOpsData({
      reportingDate: "2020-01-01",
      cutoffTime: "19:00",
      timezone: "Asia/Kolkata",
    });
    expect(emptyCalc.agencyMetrics.completedToday).toBe(0);

    // Multiple timezone check (UTC vs Asia/Kolkata)
    const utcCutoff = resolveZonedDateTime(testDate, "19:00", "UTC");
    expect(utcCutoff.getTime() - cutoffUtc.getTime()).toBe(5.5 * 60 * 60 * 1000);

    // Historical snapshot immutability + explicit corrected version
    const { report: v1 } = await generateAndSaveDailySnapshot({
      reportingDate: testDate,
      cutoffTime: "19:00",
      timezone: "Asia/Kolkata",
      triggerType: "MANUAL",
      generatedBy: admin.id,
    });
    createdReportIds.push(v1.id);
    expect(v1.version).toBe(1);

    // Mutate task after snapshot -> v1 remains immutable
    await db.update(tasksTable).set({ status: "DONE" }).where(eq(tasksTable.id, tOverdueBefore.id));
    const [v1Reloaded] = await db.select().from(dailyOpsReportsTable).where(eq(dailyOpsReportsTable.id, v1.id));
    expect((v1Reloaded.agencyMetrics as any).completedToday).toBe(1);

    // Explicit corrected version creates v2 without overwriting v1
    const { report: v2 } = await generateAndSaveDailySnapshot({
      reportingDate: testDate,
      cutoffTime: "19:00",
      timezone: "Asia/Kolkata",
      triggerType: "CORRECTION",
      correctionReason: "Post-cutoff adjustment",
      generatedBy: admin.id,
    });
    createdReportIds.push(v2.id);
    expect(v2.version).toBe(2);
    expect(v2.supersedesReportId).toBe(v1.id);
  }, 60000);

  it("handles scheduler distributed lock, duplicate scheduler tick prevention, WhatsApp/Telegram retry, and token expiration", async () => {
    const admin = await getTestAdmin();

    // Add an active management recipient
    const [recip] = await db
      .insert(dailyOpsRecipientsTable)
      .values({
        name: "Owner Test",
        roleLabel: "OWNER",
        channel: "TELEGRAM",
        telegramChatId: "123456789",
        receiveConsolidated: true,
        receiveEmployeeReports: true,
        isActive: true,
      })
      .returning();
    createdRecipientIds.push(recip.id);

    // Clear any prior lock
    await db.delete(schedulerLocksTable).where(eq(schedulerLocksTable.lockName, "daily_ops_7pm_report"));

    // Simulate 19:05 IST on 2026-02-10
    const tickTime = resolveZonedDateTime("2026-02-10", "19:05", "Asia/Kolkata");

    // First attempt fails transiently once, then succeeds on retry!
    let callCount = 0;
    const flakySender = async () => {
      callCount++;
      if (callCount === 1) {
        return { ok: false, error: "Temporary 503", retryable: true };
      }
      return { ok: true, providerMessageId: `msg-${callCount}` };
    };

    const firstRun = await runScheduledDailyOpsTick({
      now: tickTime,
      sender: flakySender,
      retryDelaysMs: [10],
    });
    expect(firstRun.executed).toBe(true);
    expect(firstRun.reportId).toBeTruthy();
    createdReportIds.push(firstRun.reportId!);

    // Duplicate scheduler execution on the same day is skipped idempotently
    const secondRun = await runScheduledDailyOpsTick({
      now: tickTime,
      sender: flakySender,
      retryDelaysMs: [10],
    });
    expect(secondRun.executed).toBe(false);

    // Test API failure + manual retry + duplicate-send prevention + token expiration
    const { report: failReport } = await generateAndSaveDailySnapshot({
      reportingDate: "2026-02-11",
      cutoffTime: "19:00",
      timezone: "Asia/Kolkata",
      triggerType: "MANUAL",
      generatedBy: admin.id,
    });
    createdReportIds.push(failReport.id);

    const expiredRes = await deliverDailyOpsReport(failReport.id, {
      sender: async () => ({
        ok: false,
        error: "Session has expired (code 190)",
        retryable: false,
        tokenExpired: true,
      }),
      retryDelaysMs: [10],
    });
    expect(expiredRes.status).toBe("FAILED");
    expect(expiredRes.failed).toBeGreaterThan(0);

    // Now retry with working sender -> succeeds without duplicating
    const retryRes = await deliverDailyOpsReport(failReport.id, {
      sender: async () => ({ ok: true, providerMessageId: "ok-after-retry" }),
      retryDelaysMs: [10],
    });
    expect(retryRes.status).toBe("SENT");
  }, 60000);
});

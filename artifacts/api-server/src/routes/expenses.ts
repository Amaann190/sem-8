import { Router } from "express";
import { db } from "@workspace/db";
import { employeeExpensesTable, usersTable, clientsTable, projectsTable } from "@workspace/db/schema";
import { eq, desc, sql, and, isNull } from "drizzle-orm";
import { setTotalCount } from "../lib/pagination";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID } from "../lib/validation";
import { requirePermission, requireAnyPermission, hasPermission } from "../middleware/auth";
import { round2, toMoney, todayIST } from "../lib/money";
import { validateBody } from "../middleware/validate";
import { ApproveExpenseBody, CreateExpenseBody, RejectExpenseBody } from "@workspace/api-zod";

const router = Router();

const EXPENSE_CATEGORIES = [
  "TRAVEL",
  "FOOD_MEALS",
  "SHOOT_LOGISTICS",
  "EQUIPMENT_RENTAL",
  "SOFTWARE_LICENSES",
  "OFFICE_SUPPLIES",
  "CLIENT_ENTERTAINMENT",
  "MARKETING_ADS",
  "OTHER",
];

const EXPENSE_STATUSES = ["SUBMITTED", "APPROVED", "REJECTED", "REIMBURSED"];

function sanitizeExpense(body: any) {
  return sanitizeAndValidate(body, {
    uuids: ["clientId", "projectId", "vendorId"],
    textDates: ["spendDate"],
    numbers: ["amount", "taxableAmount", "taxPercent", "taxAmount"],
    enums: {
      category: EXPENSE_CATEGORIES,
      status: EXPENSE_STATUSES,
      gstType: ["CGST_SGST", "IGST", "UTGST", "NONE"],
    },
  });
}

// Summary for accounting & dashboard
// Finance-wide visibility needs invoices.view or expenses.manage; plain expense users only see their own.
function seesAllExpenses(req: any): boolean {
  return hasPermission(req, "expenses.manage") || hasPermission(req, "invoices.view");
}

router.get("/summary", requireAnyPermission("invoices.view", "expenses.view"), asyncHandler(async (req, res) => {
  const expenses = seesAllExpenses(req)
    ? await db.select().from(employeeExpensesTable).where(isNull(employeeExpensesTable.deletedAt))
    : await db.select().from(employeeExpensesTable).where(and(isNull(employeeExpensesTable.deletedAt), eq(employeeExpensesTable.userId, (req as any).userId)));

  let totalExpenses = 0;
  let approvedExpenses = 0;
  let pendingExpenses = 0;
  let reimbursedExpenses = 0;
  let totalItcClaimable = 0;
  let totalTaxPaid = 0;

  for (const exp of expenses) {
    const amt = toMoney(exp.amount);
    const tax = toMoney(exp.taxAmount);
    totalExpenses = round2(totalExpenses + amt);
    totalTaxPaid = round2(totalTaxPaid + tax);

    if (exp.itcEligible && (exp.status === "APPROVED" || exp.status === "REIMBURSED")) {
      totalItcClaimable = round2(totalItcClaimable + tax);
    }

    if (exp.status === "APPROVED") approvedExpenses = round2(approvedExpenses + amt);
    else if (exp.status === "SUBMITTED") pendingExpenses = round2(pendingExpenses + amt);
    else if (exp.status === "REIMBURSED") reimbursedExpenses = round2(reimbursedExpenses + amt);
  }

  return res.json({
    totalExpenses,
    approvedExpenses,
    pendingExpenses,
    reimbursedExpenses,
    totalItcClaimable,
    totalTaxPaid,
    count: expenses.length,
  });
}));

// List expenses with employee and project info
async function listExpenses(req: any, res: any, onlyMine: boolean) {
  const { category, status, userId } = req.query as Record<string, string>;
  const conditions = [isNull(employeeExpensesTable.deletedAt)];
  if (onlyMine || !seesAllExpenses(req)) conditions.push(eq(employeeExpensesTable.userId, req.userId));

  if (category) conditions.push(eq(employeeExpensesTable.category, category));
  if (status) conditions.push(eq(employeeExpensesTable.status, status));
  if (userId) conditions.push(eq(employeeExpensesTable.userId, userId));

  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? ""), 10) || 200, 1), 200);
  const offset = Math.max(parseInt(String(req.query.offset ?? ""), 10) || 0, 0);

  const rows = await db
    .select({
      id: employeeExpensesTable.id,
      userId: employeeExpensesTable.userId,
      employeeName: usersTable.name,
      employeeEmail: usersTable.email,
      clientId: employeeExpensesTable.clientId,
      clientName: clientsTable.companyName,
      projectId: employeeExpensesTable.projectId,
      projectName: projectsTable.name,
      category: employeeExpensesTable.category,
      description: employeeExpensesTable.description,
      spendDate: employeeExpensesTable.spendDate,
      vendorName: employeeExpensesTable.vendorName,
      vendorGstin: employeeExpensesTable.vendorGstin,
      amount: employeeExpensesTable.amount,
      taxableAmount: employeeExpensesTable.taxableAmount,
      taxPercent: employeeExpensesTable.taxPercent,
      taxAmount: employeeExpensesTable.taxAmount,
      gstType: employeeExpensesTable.gstType,
      itcEligible: employeeExpensesTable.itcEligible,
      reimbursable: employeeExpensesTable.reimbursable,
      receiptReference: employeeExpensesTable.receiptReference,
      status: employeeExpensesTable.status,
      rejectionReason: employeeExpensesTable.rejectionReason,
      notes: employeeExpensesTable.notes,
      approvedAt: employeeExpensesTable.approvedAt,
      reimbursedAt: employeeExpensesTable.reimbursedAt,
      submittedAt: employeeExpensesTable.submittedAt,
      createdAt: employeeExpensesTable.createdAt,
    })
    .from(employeeExpensesTable)
    .leftJoin(usersTable, eq(employeeExpensesTable.userId, usersTable.id))
    .leftJoin(clientsTable, eq(employeeExpensesTable.clientId, clientsTable.id))
    .leftJoin(projectsTable, eq(employeeExpensesTable.projectId, projectsTable.id))
    .where(and(...conditions))
    .orderBy(desc(employeeExpensesTable.spendDate), desc(employeeExpensesTable.createdAt))
    .limit(limit)
    .offset(offset);

  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(employeeExpensesTable).where(and(...conditions));
  setTotalCount(res, n);
  return res.json(rows);
}

router.get("/mine", requireAnyPermission("invoices.view", "expenses.view"), asyncHandler(async (req, res) => listExpenses(req, res, true)));

router.get("/", requireAnyPermission("invoices.view", "expenses.view"), asyncHandler(async (req, res) => listExpenses(req, res, false)));

// Create expense
router.post("/", requireAnyPermission("expenses.view", "invoices.view"), validateBody(CreateExpenseBody), asyncHandler(async (req, res) => {
  const currentUserId = (req as any).userId;
  const { id: _id, createdAt: _ts, ...body } = req.body;
  // Approval state is server-controlled; the submitter cannot pre-approve or file for someone else
  // unless they can manage expenses.
  delete body.status;
  delete body.approvedBy;
  delete body.approvedAt;
  delete body.reimbursedAt;
  delete body.rejectionReason;
  const sanitized = sanitizeExpense(body);
  const targetUserId = hasPermission(req, "expenses.manage") && typeof body.userId === "string" && isValidUUID(body.userId)
    ? body.userId
    : currentUserId;

  if (!sanitized.description) {
    throw createError("Description is required", 400);
  }
  if (!sanitized.amount || Number(sanitized.amount) <= 0) {
    throw createError("Valid amount is required", 400);
  }

  // Amounts are computed here. `amount` is the gross paid; tax is the inclusive part at the stated rate. A
  // submitter cannot declare their own tax amount or input credit (those drive the GST ledger).
  const amt = round2(Number(sanitized.amount));
  const taxPct = round2(Number(sanitized.taxPercent) || 0);
  if (taxPct < 0 || taxPct > 100) throw createError("taxPercent must be between 0 and 100", 400, undefined, "taxPercent");
  const taxAmt = taxPct > 0 ? round2((amt * taxPct) / (100 + taxPct)) : 0;
  const taxable = round2(amt - taxAmt);
  const isManager = hasPermission(req, "expenses.manage");
  if (sanitized.vendorGstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(String(sanitized.vendorGstin).toUpperCase())) {
    throw createError("Invalid vendor GSTIN format", 400, "INVALID_GSTIN", "vendorGstin");
  }
  if (sanitized.spendDate && String(sanitized.spendDate).slice(0, 10) > todayIST()) {
    throw createError("spendDate cannot be in the future", 400, undefined, "spendDate");
  }

  const [row] = await db
    .insert(employeeExpensesTable)
    .values({
      userId: targetUserId,
      clientId: sanitized.clientId || null,
      projectId: sanitized.projectId || null,
      vendorId: sanitized.vendorId || null,
      category: sanitized.category || "OTHER",
      description: sanitized.description,
      spendDate: sanitized.spendDate || todayIST(),
      vendorName: sanitized.vendorName || null,
      vendorGstin: sanitized.vendorGstin ? String(sanitized.vendorGstin).toUpperCase() : null,
      amount: amt,
      taxableAmount: taxable,
      taxPercent: taxPct,
      taxAmount: taxAmt,
      gstType: sanitized.gstType || "CGST_SGST",
      // Only a manager may flag an expense as ITC-eligible (and only a GSTIN-backed bill can be).
      itcEligible: isManager && Boolean(body.itcEligible) && Boolean(sanitized.vendorGstin),
      reimbursable: body.reimbursable !== undefined ? Boolean(body.reimbursable) : true,
      receiptReference: sanitized.receiptReference || null,
      status: "SUBMITTED",
      notes: sanitized.notes || null,
    })
    .returning();

  return res.status(201).json(row);
}));

// Approve expense
router.patch("/:id/approve", requirePermission("expenses.manage"), validateBody(ApproveExpenseBody), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid expense ID", 400);
  const currentUserId = (req as any).userId;

  const [existing] = await db.select().from(employeeExpensesTable).where(and(eq(employeeExpensesTable.id, id), isNull(employeeExpensesTable.deletedAt)));
  if (!existing) throw createError("Expense not found", 404);
  if (existing.userId === currentUserId) throw createError("You cannot approve your own expense", 403, "SELF_APPROVAL");
  const set: Record<string, any> = { status: "APPROVED", approvedBy: currentUserId, approvedAt: new Date(), updatedAt: new Date() };
  if (req.body?.itcEligible !== undefined) {
    if (req.body.itcEligible === true && !existing.vendorGstin) {
      throw createError("ITC needs the vendor's GSTIN on the expense", 400, "VENDOR_GSTIN_REQUIRED", "itcEligible");
    }
    set.itcEligible = req.body.itcEligible === true;
  }

  const [row] = await db
    .update(employeeExpensesTable)
    .set(set)
    .where(and(eq(employeeExpensesTable.id, id), eq(employeeExpensesTable.status, "SUBMITTED"), isNull(employeeExpensesTable.deletedAt)))
    .returning();

  if (!row) throw createError("Expense is not awaiting approval", 409, "INVALID_STATUS");
  return res.json(row);
}));

// Reject expense
router.patch("/:id/reject", requirePermission("expenses.manage"), validateBody(RejectExpenseBody), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid expense ID", 400);

  const rejectionReason = typeof req.body?.rejectionReason === "string" ? req.body.rejectionReason.slice(0, 500) : undefined;
  const [row] = await db
    .update(employeeExpensesTable)
    .set({
      status: "REJECTED",
      rejectionReason: rejectionReason || "Rejected by manager/accountant",
      updatedAt: new Date(),
    })
    .where(and(eq(employeeExpensesTable.id, id), eq(employeeExpensesTable.status, "SUBMITTED"), isNull(employeeExpensesTable.deletedAt)))
    .returning();

  if (!row) throw createError("Expense not found or not awaiting approval", 404);
  return res.json(row);
}));

// Mark reimbursed
router.patch("/:id/reimburse", requirePermission("expenses.manage"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid expense ID", 400);

  const [existing] = await db.select({ userId: employeeExpensesTable.userId }).from(employeeExpensesTable).where(and(eq(employeeExpensesTable.id, id), isNull(employeeExpensesTable.deletedAt)));
  if (!existing) throw createError("Expense not found", 404);
  if (existing.userId === (req as any).userId) throw createError("You cannot reimburse your own expense", 403, "SELF_APPROVAL");

  const [row] = await db
    .update(employeeExpensesTable)
    .set({
      status: "REIMBURSED",
      reimbursedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(employeeExpensesTable.id, id), eq(employeeExpensesTable.status, "APPROVED"), isNull(employeeExpensesTable.deletedAt)))
    .returning();

  if (!row) throw createError("Expense is not approved", 409, "INVALID_STATUS");
  return res.json(row);
}));

// Delete expense
router.delete("/:id", requirePermission("expenses.manage"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid expense ID", 400);

  // Soft delete. An expense that was paid out or charged to a client stays on the books.
  const [row] = await db
    .update(employeeExpensesTable)
    .set({ deletedAt: new Date(), deletedBy: (req as any).userId, updatedAt: new Date() })
    .where(and(eq(employeeExpensesTable.id, id), isNull(employeeExpensesTable.deletedAt), isNull(employeeExpensesTable.billedInvoiceId), sql`${employeeExpensesTable.status} <> 'REIMBURSED'`))
    .returning({ id: employeeExpensesTable.id });
  if (!row) throw createError("Expense not found, or already reimbursed or billed to a client", 404);
  return res.status(204).send();
}));

export default router;

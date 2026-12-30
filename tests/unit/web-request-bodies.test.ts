// What the screens send must pass the schemas the API checks a JSON body with. If a row fails, a real screen would get
// a 400: widen the operation in lib/api-spec/openapi.yaml, do not change the payload to suit the schema.
// Payloads come from the web app's own builder where it is exported. A body that is built inside a component is written
// out by hand from the source named in the row, once as full and once as empty as the form can send it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as zod from "@workspace/api-zod";
import { buildClientUpdate } from "@/components/clients/edit-client-dialog";
import { emptyDraft, type PostRecord } from "@/components/content/content-constants";
import { changedPayload, draftFromPost, draftToPayload } from "@/components/content/post-draft";
import { buildRevisionPayload, buildUploadPatch } from "@/components/content/pc-approval-studio/studio-logic";
import { payPatch, toPayForm, type PayDetails } from "@/components/payroll/pay-details-logic";
import { blankProject, toFormData, toPayload } from "@/components/reports/report-form";
import { computePeriodRange, reportTitleFor } from "@/components/reports/report-period";
import type { WorkReport } from "@/components/reports/report-types";
import { EMPTY_LEAD_FORM, leadFormToPayload, leadToForm } from "@/components/sales/lead-logic";
import { buildProgressPatch, buildRequestPatch, buildTaskPatch, normalizeCreateInput } from "@/components/tasks/task-form-payload";
import type { TaskRow } from "@/components/tasks/task-types";
import { COMPANY_FIELDS, EMPTY_COMPANY } from "@/hooks/use-company-settings";
import { istLocalToISO } from "@/lib/ist";

const WEB = path.resolve(__dirname, "../../artifacts/agency-os/src");
const HOOKS = path.resolve(__dirname, "../../lib/api-client-react/src/generated/api.ts");

/** An operation with a JSON body, by the name of its schema without "Body". */
type Operation = { [K in keyof typeof zod]: K extends `${infer O}Body` ? O : never }[keyof typeof zod];
/** `from`: the file that makes the call, the file that builds the body when that is another one, and the function. */
type Row = { operation: Operation; from: string; bodies: Record<string, unknown> };

const row = (operation: Operation, from: string, bodies: Record<string, unknown>): Row => ({ operation, from, bodies });

const ID = "3f1c2a9e-5b7d-4c1e-9a52-0d6e8f7a1b2c";
const ID2 = "8a4d1e6b-2c3f-4b5a-8e7d-1f0c9b8a7d6e";
const URL = "https://example.com/file.mp4";
const PASSWORD = "x".repeat(12);
const LONG = "Line one\nLine two";
/** An amount after a text input was cleared or held no number: JSON turns it into null. */
const NOT_A_NUMBER = Number("abc");

/** A form as the task dialogs read it. */
const formOf = (values: Record<string, string>) => ({ get: (name: string) => values[name] ?? null });
const textFields = (keys: readonly string[], value: string) => Object.fromEntries(keys.map((key) => [key, value]));

// ── Records the builders start from ─────────────────────────────────────────────────────────────────────────────────

const post = {
  id: ID, title: "Diwali reel", platform: "INSTAGRAM", contentType: "REEL", status: "PRODUCTION", caption: "Hello",
  scheduledAt: "2026-12-30T10:30", shootDate: "2026-12-29", taskDueDate: "2026-12-29", clientId: ID, assigneeId: ID,
  publisherId: ID, assetsLink: URL, format: "REEL", needsRevision: "true", approvalStatus: "APPROVED", rejectionNote: "No",
  customProperties: [{ key: "Mood", value: "Bright" }], comments: [{ id: ID, comment: "Hi", createdAt: "2026-12-29T06:00:00.000Z" }],
  mediaFiles: [URL], coverImageUrl: URL, version: 4,
} as unknown as PostRecord;
const emptyPost = { id: ID } as PostRecord;
const fullPostDraft = draftFromPost(post);
const createdPost = (draft: typeof fullPostDraft) => ({
  ...Object.fromEntries(Object.entries(draftToPayload(draft)).filter(([key, value]) => value !== null || key === "clientId")),
  ...(draft.comments.length ? { comments: draft.comments } : {}),
});

const TASK_TEXT = ["description", "objective", "requirements", "deliverables", "notes", "assignmentNote"] as const;
const task = {
  id: ID, title: "Edit reel", status: "TODO", priority: "LOW", projectId: ID, subprojectId: ID, assigneeId: ID, requestedBy: ID,
  coAssignees: [ID], startDate: "2026-12-01T00:00:00.000Z", dueDate: "2026-12-05T00:00:00.000Z", ...textFields(TASK_TEXT, "Old"),
} as unknown as TaskRow;
const emptyTask = { id: ID, title: "Edit reel", status: "TODO" } as unknown as TaskRow;
const fullTaskForm = formOf({
  title: "Edit reel 2", status: "DONE", priority: "URGENT", projectId: ID2, subprojectId: ID2, assigneeId: ID2,
  coAssignees: JSON.stringify([ID, ID2]), startDate: "2026-12-10", dueDate: "2026-12-12", ...textFields(TASK_TEXT, LONG),
});
const clearedTaskForm = formOf({
  title: "", status: "", priority: "", projectId: "none", subprojectId: "", assigneeId: "unassigned", coAssignees: "[]",
  startDate: "", dueDate: "", ...textFields(TASK_TEXT, ""),
});
const createTaskForm = {
  title: "Edit reel", status: "TODO", priority: "MEDIUM", projectId: "", subprojectId: "", assigneeId: "", startDate: "", dueDate: "",
  ...textFields(TASK_TEXT, ""),
};

const lead = leadToForm({
  title: "Acme", stage: "PROPOSAL_SENT", companyName: "Acme", contactName: "Asha", email: "asha@example.com", phone: "9876543210",
  value: 50000.5, probability: 40, source: "Referral", expectedCloseDate: "2026-12-31", nextCallDate: "2026-12-30", description: LONG, notes: LONG,
});
const { stage: _stage, ...editedLead } = leadFormToPayload({ ...EMPTY_LEAD_FORM, title: "Acme" }, "edit");

const report = toFormData({
  title: "December", period: "Monthly", startDate: "2026-12-01", endDate: "2026-12-31", employeeName: "Asha", employeeDesignation: "Editor",
  clientHandled: "Acme", selfAssessment: LONG, summary: LONG,
  projects: [{ id: ID, projectId: ID, projectName: "Site", clientName: "Acme", taskDescription: LONG, completionPercentage: "75", hoursSpent: 12.5, status: "Completed", managerComment: "Good" }],
} as unknown as Partial<WorkReport>);
const clearedReport = { ...toFormData(null), projects: [{ ...blankProject(), completionPercentage: NOT_A_NUMBER, hoursSpent: NOT_A_NUMBER }] };
const monthRange = computePeriodRange("Monthly");

const pay: PayDetails = {
  userId: ID, name: "Asha", monthlySalary: 40000, bankAccountNo: "XXXX1234", bankIfsc: "HDFC0001234", panNumber: "ABCDE1234F",
  canEditSalary: true, canEditBank: true,
};

const clientForm = {
  companyName: "Acme", contactPerson: "Asha", phone: "9876543210", email: "asha@example.com", category: "RETAINER", health: "GREEN",
  serviceType: "Social media", platforms: "Instagram", targetAudience: "Students", notes: LONG, websiteUrl: "https://example.com",
  socialHandles: "@acme", gstin: "27ABCDE1234F1Z5", panNumber: "ABCDE1234F", billingAddress: LONG, city: "Mumbai", state: "Maharashtra",
  postalCode: "400001", monthlyRetainer: "25000.50", reels: "4", carousels: "", stories: "", statics: "",
};
const clearedClientForm = {
  ...clientForm, contactPerson: "", phone: "", email: "", serviceType: "", platforms: "", targetAudience: "", notes: "", websiteUrl: "",
  socialHandles: "", gstin: "", panNumber: "", billingAddress: "", city: "", state: "", postalCode: "", monthlyRetainer: "", reels: "",
};

const LINE = { description: "Reel", hsnSac: "998361", qty: 2.5, unitPrice: 1500.75, taxPercent: 18 };
const SHORT_LINE = { description: "Reel", hsnSac: undefined, qty: 1, unitPrice: 0, taxPercent: 0 };

// What invoice-builder sends for a blank field: nothing on a new invoice, null on a saved one.
const INVOICE_TEXT = ["dueDate", "clientGstin", "clientPhone", "clientEmail", "clientPan", "billingAddress", "clientCity", "clientPostalCode", "clientState", "notes", "termsAndConditions"];
const invoice = (blank: null | undefined) => ({
  number: undefined, invoiceType: "TAX_INVOICE", clientId: undefined, invoiceDate: "2026-12-29", currency: "INR", gstType: "CGST_SGST",
  ...Object.fromEntries(INVOICE_TEXT.map((key) => [key, blank])), discount: 0, discountType: "PERCENT", lineItems: [SHORT_LINE],
});
const fullInvoice = {
  ...invoice(undefined), ...textFields(INVOICE_TEXT, "Text"), number: "INV-001", clientId: ID, dueDate: "2027-01-10", gstType: "IGST",
  discount: 10.5, discountType: "FIXED", lineItems: [LINE, SHORT_LINE], status: "SENT",
};

const QUOTATION_TEXT = ["clientPhone", "clientEmail", "clientGstin", "clientAddress", "clientCity", "clientState", "clientPostal", "notes", "termsAndConditions", "signatureText"];
const quotation = {
  number: "QT-001", currency: "INR", clientId: ID, ...textFields(QUOTATION_TEXT, "Text"), validUntil: "2027-01-10", discount: 5.5,
  discountType: "PERCENT", lineItems: [{ ...LINE, itemName: "Reel" }],
};
const emptyQuotation = {
  number: "", currency: "INR", clientId: undefined, ...textFields(QUOTATION_TEXT, ""), validUntil: "", discount: 0, discountType: "AMOUNT",
  lineItems: [{ ...SHORT_LINE, itemName: "Reel", description: undefined }],
};

const purchaseOrder = {
  number: "PO-001", status: "SENT", orderDate: "2026-12-29", deliveryDate: "2027-01-05", vendorGstin: "27ABCDE1234F1Z5", billingAddress: LONG,
  shippingAddress: LONG, notes: LONG, termsAndConditions: LONG, lineItems: [LINE], clientId: ID, vendorId: ID, vendorNameSnapshot: "Studio One",
};
const emptyPurchaseOrder = {
  number: "", status: "DRAFT", orderDate: undefined, deliveryDate: undefined, vendorGstin: null, billingAddress: "", shippingAddress: "",
  notes: "", termsAndConditions: "", lineItems: [], clientId: null, vendorId: null,
};

const project = {
  name: "Website", description: LONG, status: "IN_PROGRESS", priority: "HIGH", clientId: ID, startDate: "2026-12-01", dueDate: "2026-12-31",
  assignedTo: ID, assignmentDescription: LONG, coAssignees: [ID, ID2],
};
const emptyProject = {
  name: "Website", description: null, status: "NOT_STARTED", priority: "MEDIUM", clientId: null, startDate: null, dueDate: null,
  assignedTo: null, assignmentDescription: null, coAssignees: [],
};

const SUBPROJECT_TEXT = ["description", "objective", "requirements", "deliverables", "notes"];
const subproject = { name: "Design", status: "IN_PROGRESS", priority: "HIGH", assignedTo: ID, ...textFields(SUBPROJECT_TEXT, LONG), startDate: "2026-12-01", dueDate: "2026-12-31" };
const emptySubproject = { name: "Design", status: "IN_PROGRESS", priority: "MEDIUM", assignedTo: "", ...textFields(SUBPROJECT_TEXT, ""), startDate: "", dueDate: "" };

const SHOOT_TEXT = ["category", "objective", "shotList", "deliverables", "equipment", "referenceLink", "notes"];
const meeting = {
  title: "Review", description: LONG, startTime: istLocalToISO("2026-12-30T10:00"), endTime: istLocalToISO("2026-12-30T11:00"),
  meetingLink: "https://example.com/meet", location: "Office", clientId: ID, projectId: ID, status: "SCHEDULED", meetingType: "SHOOT",
  shootDetails: textFields(SHOOT_TEXT, "Text"), attendeeUserIds: [ID, ID2],
};
const emptyMeeting = {
  title: "Review", description: "", startTime: istLocalToISO("2026-12-30T10:00"), endTime: istLocalToISO("2026-12-30T11:00"),
  meetingLink: "", location: "", clientId: "", projectId: "", status: "SCHEDULED", meetingType: "MEETING",
};

const IDEA_TEXT = ["campaignName", "contentPillar", "mainConcept", "creativeDirection", "objective", "targetAudience", "hook", "outline", "captionDirection", "cta", "requiredAssets"];
const idea = {
  clientId: ID, title: "Festive reel", month: "2026-12", proposedDate: "2026-12-30", contentType: "REEL", complexity: "HIGH",
  ...textFields(IDEA_TEXT, "Text"), assignedIdeatorId: ID, reviewerId: ID,
};
const emptyIdea = {
  clientId: ID, title: "Festive reel", month: "2026-12", proposedDate: "", contentType: "REEL", complexity: "MEDIUM", ...textFields(IDEA_TEXT, ""),
  assignedIdeatorId: "", reviewerId: "",
};

const scene = { id: ID, sceneNo: 1, timecode: "0-3s", visualDirection: "Close", spokenAudio: "Hi", onScreenText: "Hi" };
const shot = { id: ID, shotNumber: 1, framing: "CLOSE_UP", cameraMovement: "STATIC", description: "Hook", lightingAudioNote: "Soft", isCaptured: true, bestTakeNote: "" };
const qcChecklist = { hookChecked: true, brandGuidelinesMatched: false, subtitlesVerified: true, safeZoneChecked: true, audioBalanced: true, ctaIncluded: true };
const fastTrack = { title: "Ready Deliverable", clientId: ID, platform: "INSTAGRAM", format: "REEL", assetsLink: URL, mediaFiles: [URL], caption: "Hello" };

const STUDIO = "components/content/pc-approval-studio/use-studio-api.ts";
const CONTENT_API = "components/content/use-content-api.ts";
const CALENDAR = "components/calendar/use-public-calendar.ts";
const REPORTS = "components/reports/use-work-reports.ts";
const EMPLOYEE_PROJECTS = "pages/employee/projects.tsx";
const AI_OPS = "pages/ai-command-centre.tsx";

const upload = (args: Partial<Parameters<typeof buildUploadPatch>[0]>) => ({ ...buildUploadPatch({ post, url: "https://example.com/new.mp4", isImage: false, ...args }), version: post.version });
const revision = (args: Partial<Parameters<typeof buildRevisionPayload>[0]>) => ({
  action: "ROUTE_REVISION",
  payload: buildRevisionPayload({ targetRole: "EDITOR", revisionNote: "Fix the cut", pin: null, playheadSec: 0, hasPlayer: false, ...args }),
});

// ── One row per call ────────────────────────────────────────────────────────────────────────────────────────────────

const ROWS: Row[] = [
  // Sign-in, people and access
  row("Login", "pages/login.tsx onSubmit", { full: { email: "asha@example.com", password: PASSWORD } }),
  row("Register", "pages/register.tsx onSubmit", { full: { name: "Asha", email: "asha@example.com", password: PASSWORD } }),
  row("ChangePassword", "pages/employee/profile.tsx handleChangePassword", { full: { currentPassword: PASSWORD, newPassword: PASSWORD } }),
  row("CreateUser", "pages/users.tsx onSubmit", {
    full: { name: "Asha", email: "asha@example.com", password: PASSWORD, systemRole: "EMPLOYEE", department: "Design", allowedModules: ["tasks"] },
    empty: { name: "Asha", email: "asha@example.com", password: PASSWORD, systemRole: "EMPLOYEE", department: "", allowedModules: [] },
  }),
  row("UpdateUser", "pages/users.tsx onSubmit, toggleActive", {
    full: { name: "Asha", email: "asha@example.com", systemRole: "MANAGER", department: "Design", allowedModules: ["tasks"], monthlySalary: 42000.5 },
    "own account": { name: "Asha", email: "asha@example.com", systemRole: undefined, department: "", allowedModules: undefined },
    "salary that is no number": { name: "Asha", email: "asha@example.com", monthlySalary: NOT_A_NUMBER },
    "switched off": { isActive: false },
  }),
  row("UpdateUser", "components/UserAccessManagement.tsx handleToggleDelegation, handleModeChange, handleToggleViewAllClients, handleToggleModule", {
    delegation: { isDelegatedAdmin: true, portalMode: "MODE_1", viewAllClients: false, allowedModules: [], auditReason: "Granted" },
    "portal mode": { isDelegatedAdmin: undefined, portalMode: "MODE_2", auditReason: "Updated" },
    "all clients": { viewAllClients: true, auditReason: "Granted" },
    modules: { allowedModules: ["tasks", "clients"], auditReason: "Updated" },
  }),
  row("CreateRole", "pages/users.tsx add role button", { full: { name: "Producer", description: "Runs shoots" }, empty: { name: "Producer", description: undefined } }),
  row("SetRolePermissions", "components/access/role-matrix-editor.tsx saveMatrix", {
    full: { permissions: [{ permissionId: ID, scope: "ORG" }, { permissionId: ID2, scope: "OWN" }] },
    empty: { permissions: [] },
  }),

  // Settings
  row("UpdateSettings", "pages/settings.tsx onSubmit", {
    full: {
      agencyName: "Acme Agency", email: "asha@example.com", phone: "9876543210", address: LONG, website: "https://example.com", primaryColor: "#6366f1",
      currency: "INR", taxLabel: "GST", taxPercent: 18.5, workDayStart: "09:00", workDayEnd: "18:00", gracePeriodMin: 30, halfDayCutoffTime: "12:00",
      absentCutoffTime: "11:00", workingDays: "1,2,3,4,5",
    },
    empty: {
      agencyName: "Acme Agency", email: "", phone: "", address: "", website: "", primaryColor: "", currency: "INR", taxLabel: "", workDayStart: "",
      workDayEnd: "", halfDayCutoffTime: "", absentCutoffTime: "", workingDays: "0",
    },
  }),
  row("UpdateCompanySettings", "hooks/use-company-settings.ts, components/common/company-details-form.tsx onSubmit", {
    full: textFields(COMPANY_FIELDS, "Text"),
    empty: EMPTY_COMPANY,
  }),
  row("CreateHoliday", "components/settings/holidays-card.tsx submit", {
    full: { name: "Diwali", date: "2026-11-08", type: "NATIONAL", isPaid: false },
    empty: { name: "Diwali", date: "2026-11-08", type: "FESTIVAL", isPaid: true },
  }),

  // Attendance, leave and payroll
  row("CorrectAttendanceDay", "components/attendance/correction-dialog.tsx save", {
    full: { userId: ID, date: "2026-12-01", reason: "Forgot", status: "PRESENT", checkIn: "09:30", checkOut: "18:30", checkOutNextDay: true },
    empty: { userId: ID, date: "2026-12-01", reason: "Forgot", status: "ABSENT" },
  }),
  row("RequestAttendanceCorrection", "components/attendance/correction-dialog.tsx save", {
    full: { date: "2026-12-01", reason: "Forgot", status: "HALF_DAY", checkIn: "09:30", checkOut: "18:30", checkOutNextDay: true },
    empty: { date: "2026-12-01", reason: "Forgot", status: "PRESENT", checkIn: "09:30" },
  }),
  row("ApproveAttendanceCorrection", "components/attendance/corrections-panel.tsx decide", { full: { note: "Fine" }, empty: {} }),
  row("RejectAttendanceCorrection", "components/attendance/corrections-panel.tsx decide", { full: { note: "No" }, empty: {} }),
  row("ApproveOvertime", "components/attendance/overtime-panel.tsx review", { empty: {} }),
  row("RejectOvertime", "components/attendance/overtime-panel.tsx review", { full: { reason: "Not agreed" }, empty: {} }),
  row("ProcessAbsent", "pages/attendance.tsx handleMarkAbsent", { full: { date: "2026-12-29" } }),
  row("CreateLeaveRequest", "pages/leaves.tsx onSubmit", {
    full: { type: "CASUAL", startDate: "2026-12-30", endDate: "2026-12-31", reason: "Family" },
    empty: { type: "CASUAL", startDate: "2026-12-30", endDate: "2026-12-30", reason: "" },
  }),
  row("RejectLeaveRequest", "pages/leaves.tsx handleReject", { full: { reason: "Busy week" }, empty: undefined }),
  row("RejectLeaveRequest", "pages/approvals.tsx handleDecision", { full: { reason: "Busy week" }, empty: {} }),
  row("CancelLeave", "components/leaves/approved-leaves.tsx end", { full: { reason: "Back early" }, empty: {} }),
  row("CutLeaveShort", "components/leaves/approved-leaves.tsx end", { full: { lastDay: "2026-12-30", reason: "Back early" }, empty: { lastDay: "2026-12-30" } }),
  row("UpdatePayDetails", "components/payroll/pay-details-dialog.tsx save", {
    full: payPatch({ ...pay, bankIfsc: null, panNumber: null }, { ...toPayForm(pay), monthlySalary: "42000.50", bankAccountNo: "1234 5678" }),
    cleared: payPatch(pay, { monthlySalary: "", bankAccountNo: "", removeAccount: true, bankIfsc: "", panNumber: "" }),
    "one field": payPatch(pay, { ...toPayForm(pay), panNumber: "" }),
  }),
  row("ReopenPayrollRun", "pages/payroll.tsx reopenMutation", { full: { reason: "Salary fix" } }),

  // Clients and leads
  row("CreateClient", "pages/clients.tsx onSubmit", {
    full: {
      companyName: "Acme", contactPerson: "Asha", phone: "9876543210", email: "asha@example.com", category: "RETAINER", health: "GREEN",
      serviceType: "Social", platforms: "Instagram", targetAudience: "Students", notes: LONG, assignedTo: ID,
    },
    empty: { companyName: "Acme", contactPerson: undefined, category: "RETAINER", health: "GREEN", assignedTo: undefined },
  }),
  row("CreateClient", "components/invoices/quick-add-client.tsx", {
    full: {
      ...textFields(["gstin", "billingAddress", "city", "state", "postalCode", "phone", "email", "panNumber"], "Text"), companyName: "Acme", status: "ACTIVE", category: "ONE_TIME",
    },
    empty: { ...textFields(["gstin", "billingAddress", "city", "state", "postalCode", "phone", "email", "panNumber"], ""), companyName: "Acme", status: "ACTIVE", category: "ONE_TIME" },
  }),
  row("UpdateClient", "pages/clients.tsx onSubmit", {
    cleared: {
      companyName: "Acme", contactPerson: null, phone: null, email: null, category: "RETAINER", health: "RED", serviceType: null, platforms: null,
      targetAudience: null, notes: null, assignedTo: null,
    },
  }),
  row("UpdateClient", "pages/clients/detail.tsx handleSaveClientDetails, handleLogoUpload, components/clients/edit-client-dialog.tsx submit", {
    full: { ...buildClientUpdate(clientForm), deliverableQuotas: [{ type: "REEL", label: "Reels", monthlyQuota: 4 }] },
    cleared: { ...buildClientUpdate(clearedClientForm), deliverableQuotas: [] },
    logo: { companyName: "Acme", logoUrl: "/api/uploads/logo.png" },
  }),
  row("CreateClientActivity", "pages/clients/detail.tsx addActivityMutation", { full: { type: "NOTE", title: "Called", description: LONG }, empty: { type: "NOTE", title: "Called", description: undefined } }),
  row("CloseClientContract", "pages/clients.tsx close contract dialog", {
    full: { action: "PAUSE", reason: "Budget Freeze", targetRevivalDate: "2027-03-01", notes: LONG },
    empty: { action: "CLOSE", reason: "Other", targetRevivalDate: undefined, notes: undefined },
  }),
  row("ReviveClient", "pages/clients.tsx revive button", { full: { notes: "Revived from dashboard" } }),
  row("CreateLead", "pages/sales.tsx", { full: leadFormToPayload(lead, "create"), empty: leadFormToPayload({ ...EMPTY_LEAD_FORM, title: "Acme" }, "create") }),
  row("UpdateLead", "pages/sales.tsx, drag to a stage", { full: leadFormToPayload(lead, "edit"), cleared: editedLead, stage: { stage: "WON" } }),
  row("UpdateLead", "pages/employee/leads.tsx handleSave", {
    full: { title: "Acme", stage: "WON", nextCallDate: "2026-12-30", description: LONG, notes: LONG },
    cleared: { title: "Acme", nextCallDate: null, description: "", notes: "" },
  }),
  row("ConvertLead", "components/sales/convert-lead-dialog.tsx submit", {
    full: { monthlyRetainer: 25000.5, projectTemplate: "SOCIAL_MEDIA", createDocument: "INVOICE" },
    empty: { monthlyRetainer: 0, projectTemplate: "BRANDING", createDocument: "NONE" },
  }),

  // Projects and tasks
  row("CreateProject", "pages/projects.tsx submitForm, components/projects/project-form-dialog.tsx submit", { full: project, empty: emptyProject }),
  row("CreateProject", `${EMPLOYEE_PROJECTS} create dialog`, { full: { ...project, coAssignees: undefined }, empty: { ...emptyProject, coAssignees: undefined } }),
  row("UpdateProject", "pages/projects.tsx submitForm, components/projects/project-form-dialog.tsx submit", {
    full: project,
    cleared: emptyProject,
    "quick complete": { status: "COMPLETED", completionPercentage: 100, completionNotes: "Marked done by manager" },
    accept: { assignmentStatus: "ACCEPTED" },
    reject: { assignmentStatus: "REJECTED", rejectionReason: "No time" },
  }),
  row("UpdateProject", "components/projects/project-detail-modal.tsx", {
    start: { status: "IN_PROGRESS", completionPercentage: 25 },
    complete: { status: "COMPLETED", completionNotes: "Project marked completed", completionPercentage: 100 },
    notes: { completionNotes: LONG },
  }),
  row("UpdateProject", EMPLOYEE_PROJECTS, {
    start: { status: "IN_PROGRESS", completionPercentage: 40 },
    complete: { status: "COMPLETED", completionNotes: "Project completed", completionPercentage: 100 },
    accept: { assignmentStatus: "ACCEPTED" },
    reject: { assignmentStatus: "REJECTED", rejectionReason: "No time" },
  }),
  row("CreateSubproject", "components/projects/subprojects-manager.tsx", { full: subproject, empty: emptySubproject }),
  row("CreateSubproject", "components/tasks/dialogs/quick-add-subproject-dialog.tsx", { full: { name: "Design", status: "IN_PROGRESS", priority: "MEDIUM" } }),
  row("UpdateSubproject", "components/projects/subprojects-manager.tsx", { full: subproject, cleared: emptySubproject }),
  row("CreateProjectRequest", "components/projects/use-project-requests.ts", { full: { requestType: "EXTENSION_NEEDED", title: "More time", description: LONG } }),
  row("UpdateProjectRequestStatus", "components/projects/use-project-requests.ts", {
    full: { status: "APPROVED", adminNotes: "Fine" },
    empty: { status: "REJECTED", adminNotes: undefined },
  }),
  row("CreateTask", "components/tasks/use-task-data.ts, components/tasks/dialogs/create-task-dialog.tsx, components/tasks/employee/request-task-dialog.tsx", {
    full: normalizeCreateInput({ ...createTaskForm, projectId: ID, subprojectId: ID, assigneeId: ID, startDate: "2026-12-30", dueDate: "2026-12-31", ...textFields(TASK_TEXT, LONG) }, [ID, ID2]),
    empty: normalizeCreateInput(createTaskForm, []),
    request: normalizeCreateInput({ title: "Edit reel", priority: "MEDIUM", projectId: "", subprojectId: "", dueDate: "", description: "" }),
  }),
  row("UpdateTask", "components/tasks/use-task-data.ts, components/tasks/admin/use-admin-task-actions.ts", {
    "full edit": buildTaskPatch(task, fullTaskForm, { canMarkDone: true }),
    "first values": buildTaskPatch(emptyTask, fullTaskForm, { canMarkDone: false }),
    cleared: buildTaskPatch(task, clearedTaskForm, { canMarkDone: true }),
    "modify and approve": { ...buildTaskPatch(task, clearedTaskForm, { canMarkDone: true }), approvalStatus: "MODIFIED" },
    move: { status: "IN_REVIEW" },
    done: { status: "DONE", approvalStatus: "APPROVED" },
    "send back": { status: "IN_PROGRESS", rejectionReason: undefined },
    "approve request": { approvalStatus: "APPROVED", assigneeId: null },
    "reject request": { approvalStatus: "REJECTED", rejectionReason: null },
  }),
  row("UpdateTask", "components/tasks/employee/use-employee-task-actions.ts", {
    request: buildRequestPatch(task, fullTaskForm, true),
    "cleared request": buildRequestPatch(task, clearedTaskForm, true),
    progress: buildProgressPatch(task, { description: LONG, status: "DONE", deliverables: URL }),
    "cleared progress": buildProgressPatch(task, { description: "", status: "", deliverables: "" }),
    status: { status: "IN_PROGRESS" },
  }),
  row("UpdateTask", "components/dashboard/use-task-review-actions.ts", {
    status: { status: "IN_REVIEW" },
    approve: { status: "DONE", approvalStatus: "APPROVED" },
    "send back": { status: "IN_PROGRESS", rejectionReason: "Fix the cut" },
    "send back without a reason": { status: "IN_PROGRESS", rejectionReason: undefined },
  }),
  row("ReassignWorkloadTask", "pages/workload.tsx handleReassign", { full: { taskId: ID, newAssigneeId: ID2, reason: "Overloaded" } }),

  // Money
  row("CreateInvoice", "components/invoices/invoice-builder.tsx onSubmit", { full: fullInvoice, empty: { ...invoice(undefined), status: "DRAFT" } }),
  row("UpdateInvoice", "components/invoices/invoice-builder.tsx onSubmit", { full: fullInvoice, cleared: invoice(null) }),
  row("UpdateInvoice", "pages/invoices.tsx status menu", { full: { status: "SENT" } }),
  row("CancelInvoice", "pages/invoices.tsx cancel dialog", { full: { reason: "Wrong client" } }),
  row("GenerateRetainerInvoices", "pages/invoices.tsx generate retainers", { full: { month: "2026-12" } }),
  row("RecordInvoicePayment", "components/invoices/record-payment-dialog.tsx", {
    full: { amount: 1000.5, tdsAmount: 100.05, paymentMethod: "UPI", paymentDate: "2026-12-29", referenceNumber: "UTR1" },
    empty: { amount: 1, tdsAmount: 0, paymentMethod: "BANK_TRANSFER", paymentDate: "2026-12-29", referenceNumber: undefined },
  }),
  row("UpdateInvoicePaymentDetails", "components/invoices/record-payment-dialog.tsx", {
    full: { paymentStatus: "DELAYED_PAYMENT", delayedDays: 5, paymentNotes: LONG },
    empty: { paymentStatus: undefined, delayedDays: 0, paymentNotes: "" },
  }),
  row("CreateQuotation", "components/quotations/quotation-editor.tsx onSubmit", { full: quotation, empty: emptyQuotation }),
  row("UpdateQuotation", "components/quotations/quotation-editor.tsx onSubmit", { full: quotation, cleared: emptyQuotation }),
  row("UpdateQuotation", "pages/quotations.tsx status menu", { full: { status: "APPROVED" } }),
  row("CreateProposal", "pages/proposals.tsx onSubmit", {
    full: { title: "Social media", clientId: ID, template: "social", notes: LONG },
    empty: { title: "Social media", clientId: null, template: "social", notes: "" },
  }),
  row("UpdateProposal", "pages/proposals.tsx onSubmit, status menu", {
    full: { title: "Social media", clientId: ID, status: "SENT", template: "social", notes: LONG },
    cleared: { title: "Social media", clientId: null, status: "DRAFT", template: "social", notes: "" },
    status: { status: "SENT" },
  }),
  row("CreatePurchaseOrder", "pages/purchase-orders.tsx, components/purchase-orders/po-form-view.tsx submit", { full: purchaseOrder, empty: emptyPurchaseOrder }),
  row("UpdatePurchaseOrder", "pages/purchase-orders.tsx, components/purchase-orders/po-form-view.tsx submit", {
    full: purchaseOrder,
    cleared: { ...emptyPurchaseOrder, status: undefined, vendorNameSnapshot: null },
    status: { status: "SENT" },
  }),
  row("ReceivePurchaseOrder", "pages/purchase-orders.tsx, components/purchase-orders/po-receipt-dialog.tsx", {
    full: { receiptNumber: "R-1", receiptDate: "2026-12-29", receiptUrl: URL, vendorGstin: "27ABCDE1234F1Z5", paymentMode: "BANK_TRANSFER", itcEligible: true },
    empty: { receiptNumber: "R-1", receiptDate: "2026-12-29", receiptUrl: "", vendorGstin: "", paymentMode: "CASH", itcEligible: false },
  }),
  row("CreateExpense", "pages/expenses.tsx submit form", {
    full: {
      category: "TRAVEL", description: "Cab", spendDate: "2026-12-29", amount: 500.25, taxPercent: 5, vendorName: "Cab Co", vendorGstin: "27ABCDE1234F1Z5",
      itcEligible: true, reimbursable: true, receiptReference: URL, notes: LONG,
    },
    empty: {
      category: "OTHER", description: "Cab", spendDate: "2026-12-29", amount: 1, taxPercent: 0, vendorName: "", vendorGstin: "", itcEligible: false,
      reimbursable: false, receiptReference: "", notes: "",
    },
  }),
  row("ApproveExpense", "pages/expenses.tsx approve button", { "no body": undefined }),
  row("RejectExpense", "pages/expenses.tsx reject dialog", { full: { rejectionReason: "No receipt" } }),
  row("CreateVendor", "pages/vendors.tsx buildPayload", {
    full: {
      name: "Asha", vendorType: "INFLUENCER", email: "asha@example.com", phone: "9876543210", niche: "Food", city: "Pune", state: "Maharashtra",
      instagramHandle: "asha", followerCount: 12000, commercialRatePerReel: 1500.5,
    },
    empty: { name: "Studio One", vendorType: "VENDOR" },
  }),

  // Content
  row("CreateContentPost", `${CONTENT_API}, pages/content.tsx savePost`, { full: createdPost(fullPostDraft), empty: createdPost(emptyDraft()) }),
  row("UpdateContentPost", `${CONTENT_API}, pages/content.tsx savePost, patchPost`, {
    full: changedPayload({ ...emptyDraft(), platform: "FACEBOOK", contentType: "STORY", version: 4 }, fullPostDraft),
    cleared: changedPayload(fullPostDraft, { ...emptyDraft(), assigneeId: "none", publisherId: "none" }),
    "a post without values": { ...draftToPayload(draftFromPost(emptyPost)), version: 1 },
    "deliverable link": { assetsLink: null, version: 4 },
    assign: { assigneeId: ID },
    unassign: { assigneeId: null },
    "clear publisher": { publisherId: null },
    published: { status: "PUBLISHED" },
  }),
  row("UpdateContentPost", `${STUDIO} patchContentPost`, {
    people: { ideationAssignedTo: ID, videographerId: null, editorId: null },
    link: { assetsLink: URL, mediaUrls: [URL], status: "PRODUCTION", version: 4 },
    stage: { status: "SCHEDULED" },
    checklist: { qcChecklist, version: 4 },
    shots: { shotList: [shot, { ...shot, isCaptured: false }], version: 4 },
    script: { conceptHook: "Hook", scriptBody: LONG, scriptScenes: [scene], shotList: [shot], version: 4 },
    "new video": upload({}),
    "new cover": upload({ isImage: true }),
    "first cut without a version": { ...upload({ post: emptyPost }), version: undefined },
  }),
  row("InternalApproveContentPost", `${STUDIO} approve`, { full: { version: 4 }, empty: { version: undefined } }),
  row("ClientApproveContentPost", `${STUDIO} approve`, { full: { version: 4 }, empty: { version: undefined } }),
  row("ClientApproveContentPost", CONTENT_API, { full: { version: 4 }, empty: { version: undefined } }),
  row("BatchApproveContentPosts", `${STUDIO} batchApprove`, { full: { ids: [ID, ID2], versions: { [ID]: 4, [ID2]: 1 } }, empty: { ids: [ID], versions: { [ID]: undefined } } }),
  row("HandoffContentPost", `${STUDIO} routeRevision`, {
    "with a pin": revision({ pin: { x: 12.5, y: 80, timeSec: 3.2 } }),
    "at the playhead": revision({ playheadSec: 7.6, hasPlayer: true }),
    empty: revision({ revisionNote: "" }),
  }),
  row("HandoffContentPost", "pages/employee/content.tsx handleVideographerHandoff, handleEditorSubmitApproval", {
    "to production": { action: "TO_PRODUCTION", payload: { rawFootageUrl: URL, videographerNotes: "", editorId: ID } },
    "to production with no editor chosen": { action: "TO_PRODUCTION", payload: { rawFootageUrl: URL, videographerNotes: "", editorId: null } },
    "to review": { action: "TO_IN_REVIEW", payload: { assetsLink: URL, mediaFiles: [URL], note: "Ready for approval", qcChecklist } },
  }),
  row("GenerateContentScript", `${STUDIO} applyScriptTemplate`, { full: { topic: "Diwali", clientName: "our brand", platform: "INSTAGRAM", format: "REEL" } }),
  row("BatchUploadContentPosts", `${STUDIO} fastTrackUpload, components/content/pc-approval-studio/FastTrackDialog.tsx`, { full: { posts: [fastTrack, { ...fastTrack, caption: "" }] } }),
  row("BatchUploadContentPosts", "pages/employee/content.tsx handleFastTrackUpload", { full: { posts: [fastTrack] }, empty: { posts: [{ ...fastTrack, assetsLink: "", mediaFiles: [], caption: "" }] } }),
  row("AutoAssignContentMonth", CONTENT_API, { full: { month: "2026-12", clientId: ID }, empty: { month: "2026-12", clientId: undefined } }),
  row("CreateCalendarShare", `${STUDIO} createShare`, { full: { clientId: ID, label: "Client review" } }),
  row("CreateCalendarShare", "pages/content.tsx, components/content/content-share-dialog.tsx", {
    full: { clientId: ID, label: "Client review", expiresAt: "2026-12-31T23:59:59+05:30" },
    empty: { clientId: ID, label: undefined, expiresAt: undefined },
  }),
  row("UpdateCalendarShare", CONTENT_API, { full: { isRevoked: true }, empty: { isRevoked: false } }),
  row("CreateContentVersion", `${CONTENT_API}, components/content/DeliveryLifecyclePanel.tsx uploadVersion`, {
    full: { fileUrl: URL, fileName: "", fileType: "VIDEO/MP4", stage: "REVISED", note: LONG },
    empty: { fileUrl: URL, fileName: "", fileType: "VIDEO/MP4", stage: "REVISED", note: "" },
  }),
  row("CreateContentVersionComment", `${CONTENT_API}, components/content/DeliveryLifecyclePanel.tsx`, { full: { comment: "Cut here", timestampSec: 4.5 }, empty: { comment: "Cut here" } }),
  row("FinalUploadContentPost", `${CONTENT_API}, components/content/DeliveryLifecyclePanel.tsx`, {
    full: { finalFileName: "final.mp4", finalFileType: "MP4", finalFileVersion: "v3", finalStorageLocation: URL },
  }),
  row("PublishContentPost", `${CONTENT_API}, components/content/DeliveryLifecyclePanel.tsx`, {
    full: { publishedPlatform: "INSTAGRAM", publishedAccount: "@acme", publishedUrl: URL, publicationProofUrl: URL },
  }),
  row("PinContentComment", "components/content/drawer/comments-section.tsx", { full: { comment: LONG } }),
  row("PinContentComment", "components/content/drawer/client-feedback-panel.tsx", { full: { comment: "[REVISION RESOLVED] Done" } }),
  row("CreateSocialAccount", "pages/hawan.tsx handleAddAccount", {
    full: { clientId: ID, platform: "INSTAGRAM", handle: "@acme", profileUrl: "https://example.com/acme", pageId: "123" },
    empty: { clientId: ID, platform: "INSTAGRAM", handle: "@acme", profileUrl: undefined, pageId: undefined },
  }),
  row("IgniteSocialPosts", "pages/hawan.tsx handleIgnite", {
    full: { clientId: ID, caption: "Hello", platforms: ["INSTAGRAM", "FACEBOOK"], scheduledAt: "2026-12-30", title: "Diwali", assetsLink: "/api/uploads/a.png" },
    empty: { clientId: ID, caption: "Hello", platforms: ["INSTAGRAM"], scheduledAt: undefined, title: undefined, assetsLink: undefined },
  }),

  // Pages opened from a client link
  row("ApprovePublicCalendarPost", CALENDAR, { full: { version: 4 }, empty: { version: undefined } }),
  row("RequestPublicCalendarChanges", CALENDAR, {
    full: { subject: "Caption", category: "Caption", description: LONG, priority: "HIGH", attachmentUrl: URL, version: 4 },
    empty: { subject: "", category: "Caption", description: "", priority: "NORMAL", attachmentUrl: "", version: undefined },
  }),
  row("RejectPublicCalendarPost", CALENDAR, { full: { reason: "Off brand", version: 4 }, empty: { reason: "", version: undefined } }),
  row("SubmitPublicCalendarIdea", CALENDAR, {
    full: { title: "Festive reel", description: LONG, platform: "INSTAGRAM", contentType: "REEL", category: "General" },
    empty: { title: "Festive reel", description: "", platform: "INSTAGRAM", contentType: "POST", category: "General" },
  }),
  row("AcceptPublicProposal", "pages/proposal-share.tsx handleAccept", {
    full: { selectedTierId: "tier-1", selectedAddOnIds: ["addon-1"], signatureName: "Asha Rao" },
    empty: { selectedAddOnIds: [], signatureName: "Asha Rao" },
  }),

  // Ideation, meetings, work reports and approvals
  row("UpsertIdeationPlan", "pages/ideation.tsx savePlan", {
    full: { clientId: ID, month: "2026-12", targets: { REEL: 4, STATIC_POST: 2, CAROUSEL: 1, STORY: 8, AD: 0, OTHER: 0 } },
  }),
  row("CreateIdeationIdea", "pages/ideation.tsx saveIdea", { full: idea, empty: emptyIdea }),
  row("UpdateIdeationIdea", "pages/ideation.tsx saveIdea", { full: idea, cleared: emptyIdea, "one field": { reviewerId: "" } }),
  row("AddIdeationIdeaReference", "pages/ideation.tsx addReference", {
    full: { type: "INSTAGRAM", title: "Sample", url: URL, notes: LONG },
    empty: { type: "INSTAGRAM", title: "", url: "", notes: "Like this" },
  }),
  row("ReviewIdeationIdea", "pages/ideation.tsx reviewIdea", { full: { action: "CHANGES_REQUESTED", comment: LONG }, empty: { action: "APPROVED", comment: "" } }),
  row("CreateMeeting", "hooks/use-meetings.ts, components/meetings/meeting-form-dialog.tsx handleSubmit", { full: meeting, empty: emptyMeeting }),
  row("UpdateMeeting", "hooks/use-meetings.ts, components/meetings/meeting-form-dialog.tsx handleSubmit", {
    full: meeting,
    cleared: { ...emptyMeeting, meetingType: "SHOOT", shootDetails: textFields(SHOOT_TEXT, ""), attendeeUserIds: [] },
  }),
  row("UpdateMeetingStatus", "hooks/use-meetings.ts, pages/meetings.tsx handleStatusChange", { full: { status: "COMPLETED" } }),
  row("CreateWorkReport", `${REPORTS}, components/reports/WorkReportManager.tsx handleCreate`, {
    full: { title: reportTitleFor("Monthly", monthRange.startDate), period: "Monthly", ...monthRange, employeeName: "Asha", employeeDesignation: "EMPLOYEE" },
    empty: { title: "Report", period: "Monthly", ...monthRange, employeeName: undefined, employeeDesignation: "Team Member" },
  }),
  row("UpdateWorkReport", `${REPORTS} saveDraft, submit`, { full: toPayload(report), empty: toPayload(toFormData(null)), cleared: toPayload(clearedReport) }),
  row("RequestWorkReportChanges", `${REPORTS}, components/reports/work-report/ReportEditorView.tsx`, {
    full: { managerFeedback: LONG, projectComments: [{ projectId: ID, comment: "More detail" }] },
    empty: { managerFeedback: "", projectComments: [] },
  }),
  row("RequestWorkReportReopen", REPORTS, { full: { reason: "Missed a project" } }),
  row("ReviewWorkReportReopen", REPORTS, { approve: { action: "approve" }, reject: { action: "reject" } }),
  row("DecideApproval", "pages/approvals.tsx handleDecision", {
    full: { decision: "CHANGES_REQUESTED", comment: LONG, expectedVersion: 2, idempotencyKey: `${ID}-2-CHANGES_REQUESTED` },
    empty: { decision: "APPROVED", comment: "", expectedVersion: undefined, idempotencyKey: `${ID}-undefined-APPROVED` },
  }),
  row("SendAnnouncement", "pages/notifications.tsx handleSendAnnouncement", {
    full: { title: "Holiday", message: LONG, priority: "HIGH", targetRole: "EMPLOYEE" },
    everyone: { title: "Holiday", message: "Off", priority: "LOW", targetRole: null },
  }),

  // Daily operations, delivery and AI
  row("GenerateDailyOpsReport", "pages/daily-ops.tsx handleGenerateSnapshot", {
    full: { reportingDate: "2026-12-28", deliverNow: true, correctionReason: "Late entry" },
    empty: { reportingDate: "", deliverNow: false, correctionReason: undefined },
  }),
  row("UpdateDailyOpsSettings", "pages/daily-ops.tsx, components/daily-ops/settings-tab.tsx", {
    scheduler: { schedulerEnabled: true },
    telegram: { telegramEnabled: false },
    whatsapp: { whatsappEnabled: true },
    "ai summary": { aiSummaryEnabled: false },
  }),
  row("CreateDailyOpsRecipient", "pages/daily-ops.tsx handleAddRecipient", {
    full: { name: "Asha", roleLabel: "MANAGER", channel: "BOTH", telegramChatId: "123456", whatsappPhone: "919876543210" },
    empty: { name: "Asha", roleLabel: "MANAGER", channel: "WHATSAPP", telegramChatId: "", whatsappPhone: "" },
  }),
  row("TestDailyOpsTelegram", "pages/daily-ops.tsx handleTestTelegram", { full: { chatId: "123456" } }),
  row("CreateDeliveryTruthSnapshot", "pages/delivery-truth.tsx freezeSnapshot", { full: { month: "2026-12", clientId: ID }, empty: { month: "2026-12", clientId: undefined } }),
  row("AiFillForm", "components/common/WriteWithAI.tsx generate", { full: { prompt: "A reel for Diwali", context: "content-post" } }),
  row("AiOpsChat", `${AI_OPS} handleSend`, { full: { message: "Status?", conversationId: ID }, "first message": { message: "Status?", conversationId: null } }),
  row("UpdateAiOpsSettings", `${AI_OPS} toggleSetting`, { "kill switch": { killSwitchEnabled: true }, "shadow mode": { shadowModeEnabled: false } }),
  row("ApproveAiOpsBatch", `${AI_OPS} handleBatchAction`, {
    full: { itemOverrides: [{ itemId: ID, assigneeId: ID, status: "APPROVED" }, { itemId: ID2, assigneeId: null }, { itemId: ID, status: "REJECTED" }] },
    empty: { itemOverrides: [] },
  }),
  row("RejectAiOpsBatch", `${AI_OPS} handleBatchAction`, { full: { reason: "Rejected by manager" } }),
  row("RollbackAiOpsBatch", `${AI_OPS} handleBatchAction`, { full: { reason: "Rolled back by manager" } }),
  row("CreateAiOpsRule", `${AI_OPS} rule form`, { full: { name: "Late", triggerEvent: "DAILY_CUTOFF", conditionText: "Post is late", actionText: "Tell the manager" } }),
  row("UpdateAiOpsRule", `${AI_OPS} rule switch`, { on: { isActive: true }, off: { isActive: false } }),
  row("ReportClientError", "lib/report-client-error.ts", {
    full: { errorId: "a1b2c3", name: "TypeError", message: "x is not a function", stack: "at App", componentStack: "in App", path: "/dashboard" },
    empty: { errorId: "a1b2c3", name: undefined, message: undefined, stack: undefined, componentStack: undefined, path: "/" },
  }),
];

/** Bodies a screen sends today that their schema refuses. Move a row up into ROWS once the spec takes it. */
const REFUSED_TODAY: Row[] = [];

/** The body as the API gets it: JSON drops undefined keys and turns NaN into null, and no body is checked as {}. */
const received = (body: unknown): unknown => JSON.parse(JSON.stringify(body ?? {}));
const problemsOf = (operation: Operation, body: unknown): string[] => {
  const result = zod[`${operation}Body`].safeParse(received(body));
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
};
const each = (rows: Row[]) => rows.flatMap(({ operation, from, bodies }) => Object.entries(bodies).map(([name, body]) => ({ operation, from, name, body })));

describe("what the web app sends passes the schema of its operation", () => {
  it.each(each(ROWS))("$operation, $name ($from)", ({ operation, body }) => {
    expect(problemsOf(operation, body)).toEqual([]);
  });

  it.fails.each(each(REFUSED_TODAY))("refused today: $operation, $name ($from)", ({ operation, body }) => {
    expect(problemsOf(operation, body)).toEqual([]);
  });

  it("refuses a body that is wrong, so a passing row means something", () => {
    expect(problemsOf("CreateClient", {})).not.toEqual([]);
    expect(problemsOf("RecordInvoicePayment", { amount: "100" })).not.toEqual([]);
    expect(problemsOf("UpdateSettings", { taxPercent: NOT_A_NUMBER })).not.toEqual([]);
  });
});

// ── Every call has a row ────────────────────────────────────────────────────────────────────────────────────────────

const JSON_CALLS = new Set(["apiJson", "apiFetch", "aiApi", "fetch"]);
/** The wrappers themselves: they pass on the body of their caller. */
const WRAPPERS = new Set(["lib/api-fetch.ts"]);

/** Generated hooks that take a body: "useCreateClient" sends CreateClientBody. */
const hooksWithBody = new Set(
  [...readFileSync(HOOKS, "utf8").matchAll(/export const (use\w+) = [^\n]*\n[^\n]*\bdata\??: BodyType</g)].map((match) => match[1]),
);

/** Calls in one source file that send a JSON body. Multipart uploads pass a FormData and are not JSON. */
function jsonBodyCalls(source: string, isTsx: boolean): { calls: number; hooks: string[] } {
  const file = ts.createSourceFile(isTsx ? "f.tsx" : "f.ts", source, ts.ScriptTarget.Latest, true, isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let calls = 0;
  const hooks: string[] = [];
  const generated = /import \{([^}]*)\} from "@workspace\/api-client-react"/.exec(source)?.[1].split(/[\s,]+/) ?? [];
  const isFormData = (value: string) => source.includes(`const ${value} = new FormData(`);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(file);
      if (hooksWithBody.has(name) && generated.includes(name)) hooks.push(name);
      if (JSON_CALLS.has(name)) {
        const body = node.arguments
          .flatMap((arg) => (ts.isObjectLiteralExpression(arg) ? [...arg.properties] : []))
          .find((property) => property.name?.getText(file) === "body");
        const value = body && ts.isPropertyAssignment(body) ? body.initializer.getText(file) : "body";
        if ((body && !isFormData(value)) || (name === "aiApi" && node.arguments.length > 2)) calls += 1;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { calls, hooks };
}

const sources = readdirSync(WEB, { recursive: true, encoding: "utf8" })
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => /\.tsx?$/.test(file) && !WRAPPERS.has(file))
  .map((file) => ({ file, ...jsonBodyCalls(readFileSync(path.join(WEB, file), "utf8"), file.endsWith("x")) }));
const ALL_ROWS = [...ROWS, ...REFUSED_TODAY];

describe("every call with a JSON body has a row above", () => {
  it("finds the calls and the hooks", () => {
    expect(hooksWithBody.has("useCreateClient")).toBe(true);
    expect(hooksWithBody.has("useCheckIn")).toBe(false);
    const calls = `apiJson("/a", { method: "POST", body: { a: 1 || undefined } }); apiFetch("/a", { body }); apiJson("/a"); aiApi("/b", "POST", {});`;
    const hook = `import { useCreateClient } from "@workspace/api-client-react"; useCreateClient();`;
    expect(jsonBodyCalls(calls + hook, false)).toEqual({ calls: 3, hooks: ["useCreateClient"] });
    expect(jsonBodyCalls(`const fd = new FormData(); apiJson("/a", { method: "POST", body: fd });`, false)).toEqual({ calls: 0, hooks: [] });
  });

  it("names every file that sends one", () => {
    const missing = sources.filter(({ file, calls }) => calls > 0 && !ALL_ROWS.some(({ from }) => from.includes(file))).map(({ file }) => file);
    expect(missing).toEqual([]);
  });

  it("has a row for every generated hook a file uses", () => {
    const missing = sources.flatMap(({ file, hooks }) =>
      hooks.filter((hook) => !ALL_ROWS.some(({ operation, from }) => `use${operation}` === hook && from.includes(file))).map((hook) => `${file}: ${hook}`));
    expect(missing).toEqual([]);
  });

  it("names only files that exist", () => {
    const named = ALL_ROWS.flatMap(({ from }) => from.match(/[\w./-]+\.tsx?/g) ?? []);
    expect(named.filter((file) => !existsSync(path.join(WEB, file)))).toEqual([]);
  });
});

import type { Permission } from "@workspace/permissions";
import type { CheckName } from "../middleware/guardMeta";

// Who may call each API route: one line per method and path, without /api. This table does not guard anything; the
// middleware on the routes does. tests/unit/route-access.test.ts fails when the two differ. Runtime code must not import it.
//
// A new or changed route needs its line here. The failing test prints the line it expects: check first that it is the
// guard you meant, then paste it.
//
// `needs` is everything a signed-in account must have, all of it. `why` is the further rule inside the handler (such as
// own rows or a role check), found by reading it; no test here proves it. A line without `why` has no further access rule.
//
// Words used in `why`:
//   manager          a manager-class role (isManagerRole) or a delegated admin
//   manager role     a manager-class role only
//   task manager     a manager, or someone with both the Projects and the Tasks module
//   payroll manager  see lib/payrollAccess.ts; overtime approver: see lib/overtimeAccess.ts
//   see all clients  canViewAllClients in lib/clientAccess.ts: a manager, the Clients module, a finance module or the
//                    "view all clients" switch. Assigned clients include those of an assigned project.
//   administrator    a Super Admin, a delegated admin or a manager-level role (isProtectedAccount in lib/userGuards.ts)

/** A permission, one of several permissions, or a role check that a marked middleware makes. */
export type RouteNeed = Permission | { any: readonly Permission[] } | { check: CheckName };

export type RouteAccess =
  | { access: "public" | "signed-in"; why: string }
  | { needs: readonly [RouteNeed, ...RouteNeed[]]; why?: string }; // never empty: that is "signed-in", which needs a why

export const ROUTE_ACCESS: Readonly<Record<string, RouteAccess>> = {
  // app.ts
  "GET /health": { access: "public", why: "liveness check: a fixed answer, no data" },
  "GET /readyz": { access: "public", why: "readiness check: says only whether the database answers" },
  "GET /uploads/:filename": { access: "public", why: "no further rule: whoever knows the random file name can open the file" },

  // routes/publicCalendar.ts
  "GET /public/calendar/:shareToken": { access: "public", why: "the share token in the address is the credential: unknown, revoked or expired links are refused" },
  "POST /public/calendar/:shareToken/approve/:postId": { access: "public", why: "the share token in the address is the credential: unknown, revoked or expired links are refused; only this client's posts that wait for the client" },
  "POST /public/calendar/:shareToken/reject/:postId": { access: "public", why: "the share token in the address is the credential: unknown, revoked or expired links are refused; only this client's posts that wait for the client" },
  "POST /public/calendar/:shareToken/request-changes/:postId": { access: "public", why: "the share token in the address is the credential: unknown, revoked or expired links are refused; only this client's posts that wait for the client" },
  "POST /public/calendar/:shareToken/ideas": { access: "public", why: "the share token in the address is the credential: unknown, revoked or expired links are refused" },
  "POST /public/calendar/:shareToken/posts/:postId/pin-comment": { access: "public", why: "the share token in the address is the credential: unknown, revoked or expired links are refused; only this client's posts that the calendar shows" },
  "GET /public/portal/:token": { access: "public", why: "the portal token of the client is the credential: unknown or expired links are refused" },
  "GET /public/proposals/:token": { access: "public", why: "the share token of the proposal is the credential: unknown or revoked links are refused" },
  "POST /public/proposals/:token/accept": { access: "public", why: "the share token of the proposal is the credential; an expired, signed or closed proposal is refused" },

  // routes/auth.ts
  "POST /auth/login": { access: "public", why: "sign-in: email and password" },
  "GET /auth/me": { access: "signed-in", why: "own account only" },
  "POST /auth/refresh": { access: "public", why: "the refresh cookie is the credential, and the X-Requested-With header is required" },
  "POST /auth/logout": { access: "public", why: "ends only the sessions of the account whose cookie or token is sent" },
  "POST /auth/register": { access: "public", why: "sign-up: the new account is always a TEAM_MEMBER and stays inactive until someone with users.manage activates it" },
  "POST /auth/change-password": { access: "signed-in", why: "own account only, with the current password" },

  // routes/clientErrors.ts
  "POST /client-errors": { access: "public", why: "crash reports of the web app, also from the login page and the shared client pages; only written to the log, with a small rate limit" },

  // routes/index.ts
  "GET /daily-ops/cron": { access: "public", why: "for the scheduler: the handler requires CRON_SECRET as the bearer token" },
  "POST /daily-ops/cron": { access: "public", why: "for the scheduler: the handler requires CRON_SECRET as the bearer token" },

  // routes/clients.ts
  "GET /clients": { needs: ["clients.view"], why: "assigned clients only, unless the caller may see all clients; the portal link is shown only to a manager or the Clients module" },
  "POST /clients": { needs: ["clients.create"], why: "manager or Clients module only (role check in the handler)" },
  "GET /clients/options": { needs: [{ any: ["clients.view", "projects.view", "reports.view", "content.view"] }], why: "an empty list without clients.view; assigned clients only, unless the caller may see all clients" },
  "GET /clients/:id": { needs: ["clients.view"], why: "assigned clients only, unless manager, Clients module or \"view all clients\" (a finance module is not enough here)" },
  "PATCH /clients/:id": { needs: ["clients.edit"], why: "manager or Clients module only (role check in the handler)" },
  "DELETE /clients/:id": { needs: ["clients.delete"], why: "manager or Clients module only (role check in the handler)" },
  "POST /clients/:id/recalculate-health": { needs: ["clients.edit"], why: "manager or Clients module only (role check in the handler)" },
  "POST /clients/:id/portal-token/rotate": { needs: ["clients.edit"], why: "manager or Clients module only (role check in the handler)" },
  "DELETE /clients/:id/portal-token": { needs: ["clients.edit"], why: "manager or Clients module only (role check in the handler)" },
  "POST /clients/:id/close-contract": { needs: ["clients.edit"], why: "manager or Clients module only (role check in the handler)" },
  "POST /clients/:id/revive": { needs: ["clients.edit"], why: "manager or Clients module only (role check in the handler)" },
  "GET /clients/:id/lifecycle-history": { needs: ["clients.view"], why: "assigned clients only, unless the caller may see all clients" },
  "GET /clients/:id/contracts": { needs: ["clients.view", "invoices.view"], why: "assigned clients only, unless the caller may see all clients" },
  "GET /clients/:id/profitability": { needs: ["clients.view"], why: "assigned clients only, unless the caller may see all clients" },
  "GET /clients/:id/monthly-report-pdf": { needs: ["clients.view"], why: "assigned clients only, unless the caller may see all clients" },

  // routes/leads.ts
  "GET /leads": { needs: ["sales.view"], why: "leads the caller created, unless Super Admin or Sales module" },
  "GET /leads/pipeline-summary": { needs: ["sales.view"], why: "leads the caller created, unless Super Admin or Sales module" },
  "POST /leads": { needs: ["sales.create"] },
  "PATCH /leads/:id": { needs: ["sales.edit"], why: "leads the caller created, unless Super Admin or Sales module" },
  "DELETE /leads/:id": { needs: ["sales.delete"], why: "leads the caller created, unless Super Admin or Sales module" },
  "GET /leads/scheduled-calls": { needs: ["sales.view"], why: "leads the caller created, unless Super Admin or Sales module" },
  "POST /leads/:id/convert": { needs: ["sales.edit"], why: "leads the caller created, unless Super Admin or Sales module" },

  // routes/leadContacts.ts
  "GET /leads/:id/contacts": { needs: ["sales.view"], why: "leads the caller created, unless Super Admin or Sales module" },
  "POST /leads/:id/contacts": { needs: ["sales.create"], why: "leads the caller created, unless Super Admin or Sales module" },
  "DELETE /leads/:id/contacts/:contactId": { needs: ["sales.delete"], why: "leads the caller created, unless Super Admin or Sales module" },

  // routes/projects.ts
  "GET /projects": { needs: ["projects.view"] },
  "POST /projects": { needs: ["projects.create"], why: "manager role or Projects module only (role check in the handler)" },
  "GET /projects/subprojects": { needs: [{ any: ["projects.view", "tasks.view", "tasks.create", "tasks.edit"] }] },
  "GET /projects/requests/all": { needs: ["projects.view"], why: "own requests only, unless manager role or Projects module" },
  "PATCH /projects/requests/:requestId/status": { needs: ["projects.view"], why: "manager role or Projects module only (role check in the handler)" },
  "GET /projects/:id": { needs: ["projects.view"] },
  "PATCH /projects/:id": { needs: ["projects.edit"], why: "assigned projects only, unless manager role or Projects module; others may change only progress fields and cannot reopen a completed project" },
  "POST /projects/:id/complete": { needs: ["projects.edit"], why: "assigned projects only, unless manager role or Projects module" },
  "DELETE /projects/:id": { needs: ["projects.delete"], why: "manager role or Projects module only (role check in the handler)" },
  "GET /projects/:id/subprojects": { needs: [{ any: ["projects.view", "tasks.view", "tasks.create", "tasks.edit"] }] },
  "POST /projects/:id/subprojects": { needs: ["projects.create"] },
  "PATCH /projects/:projectId/subprojects/:subprojectId": { needs: ["projects.edit"] },
  "DELETE /projects/:projectId/subprojects/:subprojectId": { needs: ["projects.delete"] },
  "GET /projects/:id/milestones": { needs: ["projects.view"] },
  "POST /projects/:id/milestones": { needs: ["projects.edit"], why: "assigned projects only, unless manager role or Projects module" },
  "PATCH /projects/:projectId/milestones/:milestoneId": { needs: ["projects.edit"], why: "assigned projects only, unless manager role or Projects module" },
  "DELETE /projects/:projectId/milestones/:milestoneId": { needs: ["projects.edit"], why: "assigned projects only, unless manager role or Projects module" },
  "POST /projects/:id/requests": { needs: ["projects.view"], why: "no further rule: any project, saved as the caller's own request" },
  "GET /projects/:id/requests": { needs: ["projects.view"] },

  // routes/tasks.ts
  "GET /tasks": { needs: ["tasks.view"], why: "own tasks only (assignee, co-assignee, or requester while pending), unless a task manager" },
  "POST /tasks": { needs: ["tasks.create"], why: "others than a task manager only get a pending request for themselves, and need the Projects module to link a project" },
  "GET /tasks/:id": { needs: ["tasks.view"], why: "own tasks only (assignee, co-assignee, or requester while pending), unless a task manager" },
  "PATCH /tasks/:id": { needs: ["tasks.edit"], why: "own tasks only (assignee, co-assignee, or requester while pending), unless a task manager; others may change only some fields, and only their own request while it is pending" },
  "DELETE /tasks/:id": { needs: ["tasks.delete"], why: "own tasks only (assignee, co-assignee, or requester while pending), unless a task manager; others only while the request is pending or when the task has no approval status (such as the tasks made from a converted lead)" },
  "GET /tasks/:id/subtasks": { needs: ["tasks.view"], why: "own tasks only (assignee, co-assignee, or requester while pending), unless a task manager (checked on the parent task)" },
  "POST /tasks/notify-daily-summary": { needs: ["tasks.view"], why: "task manager only (role check in the handler)" },
  "GET /tasks/:id/dependencies": { needs: ["tasks.view"], why: "own tasks only (assignee, co-assignee, or requester while pending), unless a task manager" },
  "POST /tasks/:id/dependencies": { needs: ["tasks.edit"], why: "own tasks only (assignee, co-assignee, or requester while pending), unless a task manager (checked on both tasks)" },
  "POST /tasks/:id/dependencies/:depId/override": { needs: ["tasks.edit"], why: "task manager only (role check in the handler)" },
  "GET /tasks/:id/checklists": { needs: ["tasks.view"], why: "own tasks only (assignee, co-assignee, or requester while pending), unless a task manager" },
  "POST /tasks/:id/checklists": { needs: ["tasks.edit"], why: "own tasks only (assignee, co-assignee, or requester while pending), unless a task manager" },
  "PATCH /tasks/:id/checklists/:itemId": { needs: ["tasks.edit"], why: "own tasks only (assignee, co-assignee, or requester while pending), unless a task manager" },

  // routes/content.ts
  "GET /content-posts": { needs: ["content.view"] },
  "GET /content-posts/clients": { needs: ["content.view"] },
  "POST /content-posts": { needs: ["content.create"], why: "manager only (role check in the handler)" },
  "POST /content-posts/batch-upload": { needs: ["content.create"], why: "assigned clients only, unless manager or the caller may see all clients" },
  "POST /content-posts/batch-approve": { needs: ["content.edit"], why: "manager only (role check in the handler)" },
  "POST /content-posts/:id/handoff": { needs: ["content.edit"], why: "manager, or a person named on the post (owner, assignee, ideator, videographer, editor, approver)" },
  "POST /content-posts/ai-script-generate": { needs: ["content.view"], why: "no further rule: returns a blank script template and stores nothing" },
  "GET /content-posts/shoot-sheet-pdf": { needs: ["content.view"], why: "a chosen client must be one the caller may see; without one the sheet covers every client" },
  "PATCH /content-posts/:id": { needs: ["content.edit"], why: "any post; others than a manager cannot approve or change title, caption, client, platform, type, format, priority, post date, shoot date, status, assignee, ideator, videographer, editor, approver or publisher, but they can change the current owner (the linked task moves to that person), the task due date, the script and the creative; the publisher may mark the post as published" },
  "POST /content-posts/:id/comments/pin": { needs: ["content.edit"] },
  "DELETE /content-posts/:id/comments/:commentId": { needs: ["content.edit"], why: "own comments only, unless manager; a client's comment is never removed" },
  "DELETE /content-posts/:id": { needs: ["content.delete"], why: "manager only (role check in the handler)" },
  "POST /content-posts/:id/internal-approve": { needs: ["content.edit"], why: "manager only (role check in the handler)" },
  "POST /content-posts/:id/client-approve": { needs: ["content.edit"], why: "manager only (role check in the handler)" },
  "POST /content-posts/check-upcoming-approvals": { needs: ["content.view"], why: "no further rule: anyone with content.view can notify all managers, up to 5 notices per call, as often as they like (today's behaviour; open question for the owner)" },
  "POST /content-posts/:id/approve": { needs: ["content.edit"], why: "manager only (role check in the handler)" },
  "POST /content-posts/:id/reject": { needs: ["content.edit"], why: "manager only (role check in the handler)" },
  "POST /content-posts/shares": { needs: ["content.create"], why: "assigned clients only, unless the caller may see all clients" },
  "GET /content-posts/shares": { needs: ["content.view"], why: "assigned clients only, unless the caller may see all clients; the share token is shown only to managers" },
  "POST /content-posts/shares/:id/regenerate": { needs: ["content.create"], why: "assigned clients only, unless the caller may see all clients" },
  "PATCH /content-posts/shares/:id": { needs: ["content.edit"], why: "assigned clients only, unless the caller may see all clients" },
  "DELETE /content-posts/shares/:id": { needs: ["content.delete"], why: "assigned clients only, unless the caller may see all clients" },
  "GET /content-posts/:id/versions": { needs: ["content.view"] },
  "POST /content-posts/:id/versions": { needs: ["content.edit"] },
  "POST /content-posts/:id/versions/:versionId/comments": { needs: ["content.view"], why: "no further rule: any post, saved as the caller's own comment" },
  "POST /content-posts/:id/final-upload": { needs: [{ any: ["content.edit", "publishing.publish", "publishing.manage"] }] },
  "POST /content-posts/:id/publish": { needs: [{ any: ["publishing.publish", "publishing.manage", "content.edit"] }] },
  "POST /content-posts/:id/verify-publication": { needs: [{ any: ["publishing.manage", "approvals.approve"] }], why: "never a publication the caller reported, unless Super Admin" },
  "POST /content-posts/auto-assign-month": { needs: ["content.edit"], why: "manager only (role check in the handler)" },
  "GET /content-posts/:id": { needs: ["content.view"] },

  // routes/invoices.ts
  "GET /invoices/financial-summary": { needs: ["invoices.view"] },
  "GET /invoices/ageing": { needs: ["invoices.view"] },
  "GET /invoices/next-number": { needs: ["invoices.view"] },
  "GET /invoices": { needs: ["invoices.view"] },
  "GET /invoices/:id": { needs: ["invoices.view"] },
  "POST /invoices": { needs: ["invoices.create"] },
  "POST /invoices/generate-retainers": { needs: ["invoices.create"] },
  "POST /invoices/:id/convert-to-tax-invoice": { needs: ["invoices.edit"] },
  "PATCH /invoices/:id": { needs: ["invoices.edit"] },
  "POST /invoices/:id/cancel": { needs: ["invoices.edit"] },
  "DELETE /invoices/:id": { needs: ["invoices.delete"] },
  "GET /invoices/:id/payments": { needs: ["invoices.view"] },
  "POST /invoices/:id/payments": { needs: ["invoices.edit"] },
  "DELETE /invoices/:id/payments/:paymentId": { needs: ["invoices.delete"] },
  "PATCH /invoices/:id/payment": { needs: ["invoices.edit"] },
  "POST /invoices/export-excel": { needs: ["invoices.view"], why: "no further rule: turns the data in the request into a file and stores nothing" },
  "GET /invoices/:id/excel": { needs: ["invoices.view"] },
  "POST /invoices/export-pdf": { needs: ["invoices.view"], why: "no further rule: turns the data in the request into a file and stores nothing" },
  "GET /invoices/:id/pdf": { needs: ["invoices.view"] },

  // routes/quotations.ts
  "GET /quotations": { needs: ["quotations.view"] },
  "GET /quotations/:id": { needs: ["quotations.view"] },
  "POST /quotations": { needs: ["quotations.create"] },
  "PATCH /quotations/:id": { needs: ["quotations.edit"] },
  "DELETE /quotations/:id": { needs: ["quotations.delete"] },
  "POST /quotations/:id/convert-to-invoice": { needs: ["quotations.edit", "invoices.create"] },
  "POST /quotations/:id/convert-to-proforma-invoice": { needs: ["quotations.edit", "invoices.create"] },

  // routes/proposals.ts
  "GET /proposals": { needs: ["proposals.view"] },
  "GET /proposals/:id": { needs: ["proposals.view"] },
  "POST /proposals": { needs: ["proposals.create"] },
  "PATCH /proposals/:id": { needs: ["proposals.edit"] },
  "DELETE /proposals/:id": { needs: ["proposals.delete"] },

  // routes/users.ts
  "GET /users/audit-logs": { needs: ["users.view"], why: "the values in pay detail changes are hidden unless payroll manager, leave details unless the caller may see all leave; every other row is shown as stored, including payroll run totals and deleted work reports" },
  "GET /users": { needs: ["users.view"], why: "salaries are shown only to a Super Admin" },
  "GET /users/assignees": { needs: [{ any: ["projects.create", "projects.edit", "content.view", "ideation.view", "attendance.manage"] }], why: "roles are not shown to someone who holds only attendance.manage" },
  "POST /users": { needs: ["users.manage"], why: "only a Super Admin may create a manager-level account, give a role with a permission that the caller does not hold or that is root-only, or set modules, delegated access and \"view all clients\"" },
  "PATCH /users/:id": { needs: ["users.manage"], why: "only a Super Admin may change modules, delegated access, portal mode, \"view all clients\" or pay rates, give a manager-level role or a role with a permission that the caller does not hold or that is root-only, change a Super Admin account at all, change the role, email or status of another administrator account, or change the email of someone with access that the caller does not have; never one's own access" },
  "DELETE /users/:id": { needs: ["users.manage"], why: "never one's own account; an administrator account only by a Super Admin" },
  "POST /users/:id/reset-password": { needs: ["users.manage"], why: "never one's own account; an administrator account, or one with access that the caller does not have, only by a Super Admin" },

  // routes/roles.ts
  "GET /roles": { needs: ["users.view"] },
  "POST /roles": { needs: ["users.manage"], why: "only a Super Admin may create a manager-level role" },
  "GET /roles/matrix": { needs: ["users.view"] },
  "PUT /roles/:id/permissions": { needs: ["users.manage"], why: "Super Admin or delegated admin only; a delegated admin may add only permissions they hold; a manager-level role or a root-only permission only by a Super Admin" },
  "GET /roles/users/:userId": { needs: ["users.view"] },
  "PUT /roles/users/:userId": { needs: ["users.manage"], why: "Super Admin or delegated admin only, never for oneself; a delegated admin may add only roles and permissions within what they hold; an administrator account, a manager-level role or a root-only permission only by a Super Admin" },

  // routes/dashboard.ts
  "GET /dashboard/stats": { access: "signed-in", why: "own tasks, requests, leave and projects; manager roles also see all tasks in review; a Super Admin sees everything" },
  "GET /dashboard/setup": { needs: [{ check: "root" }] },
  "GET /dashboard/revenue-chart": { needs: ["invoices.view"] },
  "GET /dashboard/project-health": { needs: ["projects.view"], why: "projects the caller created or works on, unless manager role or Projects module" },
  "GET /dashboard/recent-activity": { needs: ["tasks.view"], why: "own tasks, requests, leave and projects only, unless Super Admin" },

  // routes/attendance.ts
  "GET /attendance": { needs: ["attendance.view"], why: "own attendance only, unless manager" },
  "POST /attendance/check-in": { needs: ["attendance.record"], why: "own attendance only" },
  "POST /attendance/process-absent": { needs: ["attendance.manage"], why: "manager only (role check in the handler)" },
  "POST /attendance/check-out": { needs: ["attendance.record"], why: "own attendance only" },
  "GET /attendance/today": { needs: ["attendance.view"], why: "own attendance only" },
  "POST /attendance/start-break": { needs: ["attendance.record"], why: "own attendance only" },
  "POST /attendance/end-break": { needs: ["attendance.record"], why: "own attendance only" },
  "POST /attendance/overtime-check-in": { needs: ["attendance.record"], why: "own attendance only" },
  "POST /attendance/overtime-check-out": { needs: ["attendance.record"], why: "own attendance only" },
  "GET /attendance/overtime/access": { needs: ["attendance.view"], why: "tells only what the caller may do" },
  "GET /attendance/overtime": { needs: ["attendance.view"], why: "own overtime only, unless overtime approver" },
  "POST /attendance/overtime/:id/approve": { needs: ["attendance.view", { check: "overtimeApprover" }], why: "never the caller's own overtime" },
  "POST /attendance/overtime/:id/reject": { needs: ["attendance.view", { check: "overtimeApprover" }], why: "never the caller's own overtime" },
  "GET /attendance/corrections": { needs: ["attendance.view"], why: "own corrections only, unless the caller holds attendance.manage" },
  "POST /attendance/corrections": { needs: ["attendance.record"], why: "for the caller's own attendance only" },
  "POST /attendance/corrections/:id/withdraw": { needs: ["attendance.record"], why: "own corrections only" },
  "POST /attendance/corrections/direct": { needs: ["attendance.manage"], why: "never the caller's own attendance" },
  "POST /attendance/corrections/:id/approve": { needs: ["attendance.manage"], why: "never the caller's own correction" },
  "POST /attendance/corrections/:id/reject": { needs: ["attendance.manage"], why: "never the caller's own correction" },

  // routes/leaves.ts
  "GET /leaves": { needs: ["leave.view"], why: "own leave only, unless manager or the caller holds leave.approve" },
  "POST /leaves": { needs: ["leave.apply"], why: "for the caller only" },
  "POST /leaves/:id/approve": { needs: ["leave.approve"], why: "never the caller's own leave" },
  "POST /leaves/:id/reject": { needs: ["leave.approve"], why: "never the caller's own leave" },
  "POST /leaves/:id/withdraw": { needs: ["leave.apply"], why: "own leave only" },
  "GET /leaves/:id/unused": { needs: ["leave.approve"], why: "never the caller's own leave" },
  "POST /leaves/:id/cancel": { needs: ["leave.approve"], why: "never the caller's own leave" },
  "POST /leaves/:id/cut-short": { needs: ["leave.approve"], why: "never the caller's own leave" },
  "GET /leaves/balance": { needs: ["leave.view"], why: "own balance only, unless manager" },

  // routes/settings.ts
  "GET /settings/company": { needs: [{ any: ["invoices.view", "quotations.view", "purchase_orders.view", "settings.view", "expenses.view"] }] },
  "PUT /settings/company": { needs: ["settings.update"] },
  "GET /settings": { needs: ["settings.view"] },
  "PATCH /settings": { needs: ["settings.update"] },

  // routes/purchase-orders.ts
  "GET /purchase-orders": { needs: ["purchase_orders.view"] },
  "GET /purchase-orders/:id": { needs: ["purchase_orders.view"] },
  "POST /purchase-orders": { needs: ["purchase_orders.create"] },
  "PATCH /purchase-orders/:id": { needs: ["purchase_orders.edit"] },
  "PATCH /purchase-orders/:id/receipt": { needs: ["purchase_orders.edit"] },
  "DELETE /purchase-orders/:id": { needs: ["purchase_orders.delete"] },

  // routes/social-accounts.ts
  "GET /social-accounts": { needs: ["clients.view"], why: "assigned clients only, unless the caller may see all clients" },
  "POST /social-accounts": { needs: ["clients.create"], why: "assigned clients only, unless the caller may see all clients" },
  "PATCH /social-accounts/:id": { needs: ["clients.edit"], why: "assigned clients only, unless the caller may see all clients" },
  "DELETE /social-accounts/:id": { needs: ["clients.delete"], why: "assigned clients only, unless the caller may see all clients" },
  "POST /social-accounts/ignite": { needs: ["clients.edit"], why: "assigned clients only, unless the caller may see all clients" },

  // routes/uploads.ts
  "POST /uploads": { needs: ["attachments.upload"] },

  // routes/activityLogs.ts
  "GET /clients/:clientId/activity": { needs: ["clients.view"], why: "assigned clients only, unless the caller may see all clients" },
  "POST /clients/:clientId/activity": { needs: ["clients.edit"], why: "assigned clients only, unless the caller may see all clients" },
  "DELETE /clients/:clientId/activity/:id": { needs: ["clients.edit"], why: "assigned clients only, unless the caller may see all clients" },

  // routes/time.ts
  "POST /time/timer": { needs: ["time.log"], why: "saved for the caller only" },
  "GET /time": { needs: ["time.view"], why: "own time entries only, unless manager" },
  "GET /time/active": { needs: ["time.view"], why: "own timer only" },
  "POST /time/start": { needs: ["time.log"], why: "own timer only" },
  "POST /time/stop": { needs: ["time.log"], why: "own timer only" },

  // routes/feedback.ts
  "POST /client/feedback": { needs: ["content.view"], why: "no further rule: any post, saved as the caller's own comment" },

  // routes/attachments.ts
  "GET /attachments": { needs: ["attachments.view"], why: "by type of record. Client, project, content or work report: that module or a manager role. Leave or attendance: that module or Super Admin. Invoice, quotation, proposal or purchase order: any finance module, not only its own, or Super Admin. Task: own tasks only, unless a task manager" },
  "POST /attachments": { needs: ["attachments.upload"], why: "by type of record. Client, project, content or work report: that module or a manager role. Leave or attendance: that module or Super Admin. Invoice, quotation, proposal or purchase order: any finance module, not only its own, or Super Admin. Task: own tasks only, unless a task manager" },
  "POST /attachments/upload": { needs: ["attachments.upload"], why: "by type of record. Client, project, content or work report: that module or a manager role. Leave or attendance: that module or Super Admin. Invoice, quotation, proposal or purchase order: any finance module, not only its own, or Super Admin. Task: own tasks only, unless a task manager" },
  "DELETE /attachments/:id": { needs: ["attachments.upload"], why: "by type of record. Client, project, content or work report: that module or a manager role. Leave or attendance: that module or Super Admin. Invoice, quotation, proposal or purchase order: any finance module, not only its own, or Super Admin. Task: own tasks only, unless a task manager, and there others remove only files they uploaded; on all other records anyone who passes may remove any file" },

  // routes/ai.ts
  "GET /ai/status": { needs: [{ any: ["quotations.create", "invoices.create", "proposals.create", "purchase_orders.create", "tasks.create", "content.create", "clients.create", "sales.create"] }], why: "no further rule: tells which forms the caller may fill and whether an AI key is set up, never the key" },
  "POST /ai/fill-form": { needs: [{ any: ["quotations.create", "invoices.create", "proposals.create", "purchase_orders.create", "tasks.create", "content.create", "clients.create", "sales.create"] }], why: "the permission of the chosen form; naming a client also needs content.create and access to that client" },
  "POST /ai/generate": { needs: ["content.create"], why: "a named client must be one the caller may see" },
  "POST /ai/generate-template": { needs: ["content.create"] },
  "POST /ai/generate-clause": { needs: ["content.create"] },
  "POST /ai/generate-calendar": { needs: ["content.create"], why: "assigned clients only, unless the caller may see all clients" },

  // routes/meetings.ts
  "GET /meetings": { needs: [{ check: "meetingsSection" }, "meetings.view"], why: "every meeting; filtering by client or project needs that section" },
  "GET /meetings/:id": { access: "signed-in", why: "organiser, creator and invitees, or a manager role or the Meetings module (checked in the handler; the section check above skips this route)" },
  "POST /meetings": { needs: [{ check: "meetingsSection" }, "meetings.create"], why: "linking a client or project, inviting others and planning a shoot need the Clients, Projects or Team section" },
  "PUT /meetings/:id": { needs: [{ check: "meetingsSection" }, "meetings.edit"], why: "the handler also has an organiser rule, but it never applies: everyone who passes the Meetings section check may change any meeting; linking a client or project and changing invitees need the Clients, Projects or Team section" },
  "PATCH /meetings/:id/status": { needs: [{ check: "meetingsSection" }, "meetings.edit"], why: "the handler also has an organiser rule, but it never applies: everyone who passes the Meetings section check may change any meeting" },
  "DELETE /meetings/:id": { needs: [{ check: "meetingsSection" }, "meetings.delete"], why: "the handler also has an organiser rule, but it never applies: everyone who passes the Meetings section check may permanently delete any meeting" },

  // routes/notifications.ts
  "GET /notifications": { access: "signed-in", why: "own notifications only" },
  "PATCH /notifications/read-all": { access: "signed-in", why: "own notifications only" },
  "DELETE /notifications/clear-all": { access: "signed-in", why: "own notifications only" },
  "PATCH /notifications/:id/read": { access: "signed-in", why: "own notifications only" },
  "DELETE /notifications/:id": { access: "signed-in", why: "own notifications only" },
  "POST /notifications/announcement": { needs: ["users.manage"] },

  // routes/employees.ts
  "GET /employees": { needs: ["users.view"], why: "salary and emergency contact are hidden unless payroll manager or one's own" },
  "GET /employees/:id": { needs: ["users.view"], why: "salary and emergency contact are hidden unless payroll manager or one's own" },

  // routes/workReports.ts
  "GET /work-reports/auto-fill": { needs: ["reports.view"], why: "own tasks and time; another person's report only with reports.approve" },
  "GET /work-reports": { needs: ["reports.view"], why: "own reports only, unless manager or Reports module" },
  "GET /work-reports/:id": { needs: ["reports.view"], why: "own reports only, unless manager or Reports module" },
  "POST /work-reports": { needs: ["reports.view"], why: "no further rule: saved as the caller's own report" },
  "PUT /work-reports/:id": { needs: ["reports.view"], why: "own reports only, unless the caller holds reports.approve; one's own only as a draft or when changes were requested" },
  "POST /work-reports/:id/submit": { needs: ["reports.view"], why: "own reports only, unless the caller holds reports.approve" },
  "POST /work-reports/:id/review-status": { needs: ["reports.view", "reports.approve"], why: "manager or Reports module too (role check in the handler)" },
  "POST /work-reports/:id/request-changes": { needs: ["reports.view", "reports.approve"], why: "manager or Reports module too (role check in the handler); never one's own report" },
  "POST /work-reports/:id/approve": { needs: ["reports.view", "reports.approve"], why: "manager or Reports module too (role check in the handler); never one's own report" },
  "POST /work-reports/:id/request-reopen": { needs: ["reports.view"], why: "own reports only, unless the caller holds reports.approve" },
  "POST /work-reports/:id/review-reopen": { needs: ["reports.view", "reports.approve"], why: "manager or Reports module too (role check in the handler); never one's own report" },
  "POST /work-reports/:id/archive": { needs: ["reports.view"], why: "own reports only, unless the caller holds reports.approve" },
  "POST /work-reports/:id/restore": { needs: ["reports.view"], why: "own reports only, unless the caller holds reports.approve" },
  "DELETE /work-reports/:id": { needs: ["reports.view"], why: "own reports only, unless the caller holds reports.approve; one's own only as a draft" },
  "GET /work-reports/:id/pdf": { needs: ["reports.view"], why: "own reports only, unless manager or Reports module" },

  // routes/performance.ts
  "GET /performance/monthly": { needs: ["reports.view"], why: "own figures only, unless manager or Reports module" },

  // routes/expenses.ts
  "GET /expenses/summary": { needs: [{ any: ["invoices.view", "expenses.view"] }], why: "own expenses only, unless the caller holds expenses.manage or invoices.view" },
  "GET /expenses/mine": { needs: [{ any: ["invoices.view", "expenses.view"] }], why: "own expenses only" },
  "GET /expenses": { needs: [{ any: ["invoices.view", "expenses.view"] }], why: "own expenses only, unless the caller holds expenses.manage or invoices.view" },
  "POST /expenses": { needs: [{ any: ["expenses.view", "invoices.view"] }], why: "saved for the caller; only expenses.manage may file for someone else or mark tax credit" },
  "PATCH /expenses/:id/approve": { needs: ["expenses.manage"], why: "never the caller's own expense" },
  "PATCH /expenses/:id/reject": { needs: ["expenses.manage"] },
  "PATCH /expenses/:id/reimburse": { needs: ["expenses.manage"], why: "never the caller's own expense" },
  "DELETE /expenses/:id": { needs: ["expenses.manage"] },

  // routes/gst.ts
  "GET /gst/summary": { needs: ["invoices.view"] },
  "GET /gst/ledger-summary": { needs: ["invoices.view"] },

  // routes/vendors.ts
  "GET /vendors": { needs: ["purchase_orders.view"] },
  "GET /vendors/:id": { needs: ["purchase_orders.view"] },
  "POST /vendors": { needs: ["purchase_orders.create"] },
  "PATCH /vendors/:id": { needs: ["purchase_orders.edit"] },
  "DELETE /vendors/:id": { needs: ["purchase_orders.delete"] },

  // routes/holidays.ts
  "GET /holidays": { needs: ["attendance.view"] },
  "GET /holidays/access": { needs: ["attendance.view"], why: "tells only what the caller may do" },
  "POST /holidays": { needs: ["attendance.manage"] },
  "DELETE /holidays/:id": { needs: ["attendance.manage"] },

  // routes/shoots.ts
  "GET /shoots": { needs: ["content.view"] },
  "GET /shoots/:id": { needs: ["content.view"] },
  "POST /shoots": { needs: ["content.create"] },
  "PATCH /shoots/:id": { needs: ["content.edit"] },
  "DELETE /shoots/:id": { needs: ["content.delete"] },
  "GET /shoots/:id/call-sheet-pdf": { needs: ["content.view"] },

  // routes/payroll.ts
  "GET /payroll/summary": { needs: ["attendance.view"], why: "own row only, unless payroll manager" },
  "GET /payroll/runs": { needs: ["attendance.view", { check: "payrollManager" }] },
  "POST /payroll/runs/:month/finalize": { needs: ["attendance.view", { check: "payrollManager" }] },
  "POST /payroll/runs/:month/reopen": { needs: ["attendance.view", { check: "root" }] },
  "GET /payroll/:userId/pay-details": { needs: ["attendance.view", { check: "payrollManager" }] },
  "PATCH /payroll/:userId/pay-details": { needs: ["attendance.view", { check: "payrollManager" }], why: "a salary only by a Super Admin; the bank details of an administrator account only by that person or a Super Admin" },
  "GET /payroll/:userId/payslip": { needs: ["attendance.view"], why: "own payslip only, unless payroll manager" },
  "GET /payroll/:userId/payslip-pdf": { needs: ["attendance.view"], why: "own payslip only, unless payroll manager" },

  // routes/approvals.ts
  "GET /approvals": { needs: ["approvals.view"], why: "requests the caller made or has to decide, unless manager" },
  "POST /approvals": { needs: ["approvals.view"], why: "no role rule, and no check that the caller has anything to do with the task or idea: any existing one without an open request; saved as the caller's own request, which cannot name the caller as approver" },
  "POST /approvals/:id/decide": { needs: ["approvals.approve"], why: "never the caller's own request; one with a named approver or delegate only by one of those two or a Super Admin; the ideator or creator of an idea cannot approve or reject it" },
  "POST /approvals/:id/delegate": { needs: ["approvals.approve"], why: "a request with a named approver only by that person, their delegate or a Super Admin; never to the requester" },

  // routes/ideation.ts
  "GET /ideation/access": { needs: ["ideation.view"], why: "tells only what the caller may do" },
  "GET /ideation/plans": { needs: ["ideation.view"] },
  "POST /ideation/plans": { needs: ["ideation.create"] },
  "GET /ideation/overview": { needs: ["ideation.view"] },
  "GET /ideation/ideas": { needs: ["ideation.view"] },
  "POST /ideation/ideas": { needs: ["ideation.create"] },
  "PATCH /ideation/ideas/:id": { needs: ["ideation.edit"] },
  "POST /ideation/ideas/:id/references": { needs: ["ideation.edit"] },
  "DELETE /ideation/ideas/:id/references/:refId": { needs: ["ideation.edit"] },
  "POST /ideation/ideas/:id/submit": { needs: ["ideation.create"] },
  "POST /ideation/ideas/:id/review": { needs: ["ideation.approve"], why: "the ideator or creator of an idea cannot approve or reject it" },

  // routes/deliveryTruth.ts
  "GET /delivery-truth/dashboard": { needs: [{ any: ["reports.view", "content.view", "projects.view"] }], why: "assigned clients only, unless the caller may see all clients" },
  "GET /delivery-truth/snapshots": { needs: [{ any: ["reports.view", "content.view"] }], why: "assigned clients only, unless the caller may see all clients; whole-agency snapshots only for those who may" },
  "POST /delivery-truth/snapshots": { needs: ["approvals.manage"] },

  // routes/workload.ts
  "GET /workload/summary": { needs: ["tasks.view"], why: "own row only, unless a task manager" },
  "POST /workload/reassign": { needs: ["tasks.edit"], why: "task manager only (role check in the handler)" },
  "GET /workload/my-workspace": { needs: ["tasks.view"], why: "counts of the caller's own work; a Publisher or Super Admin also gets the publishing counts of all posts" },

  // routes/dailyOps.ts
  "GET /daily-ops/live": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "GET /daily-ops/reports": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "GET /daily-ops/reports/:id": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "GET /daily-ops/reports/:id/export": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "POST /daily-ops/reports/generate": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "POST /daily-ops/reports/:id/deliver": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "GET /daily-ops/settings": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "PATCH /daily-ops/settings": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "GET /daily-ops/recipients": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "POST /daily-ops/recipients": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "PATCH /daily-ops/recipients/:id": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "DELETE /daily-ops/recipients/:id": { needs: ["reports.view", { check: "dailyOpsManager" }] },
  "POST /daily-ops/test-telegram": { needs: ["reports.view", { check: "dailyOpsManager" }] },

  // modules/ai/aiOpsRoutes.ts
  "GET /ai-ops/status": { access: "signed-in", why: "no further rule: any signed-in account sees the AI settings, the address and models of the AI server, the counts and whether Telegram is set up, although the rest of /ai-ops is for managers (today's behaviour; open question for the owner)" },
  "PATCH /ai-ops/settings": { needs: [{ check: "aiManager" }] },
  "POST /ai-ops/chat": { needs: [{ check: "aiManager" }], why: "continues only the caller's own conversation; 'approve all' and billing figures only when the system role itself is a manager role, and billing also needs invoices.view (refused in the reply, not with 403)" },
  "GET /ai-ops/conversations/:id/messages": { needs: [{ check: "aiManager" }], why: "own conversations only, unless Super Admin" },
  "GET /ai-ops/batches": { needs: [{ check: "aiManager" }] },
  "POST /ai-ops/batches/:id/approve": { needs: [{ check: "aiManager" }], why: "the system role itself must be a manager role; a job title is not enough" },
  "POST /ai-ops/batches/:id/reject": { needs: [{ check: "aiManager" }] },
  "POST /ai-ops/batches/:id/rollback": { needs: [{ check: "aiManager" }] },
  "GET /ai-ops/employee-intelligence": { needs: [{ check: "aiManager" }] },
  "POST /ai-ops/employee-intelligence/recompute": { needs: [{ check: "aiManager" }] },
  "GET /ai-ops/memory": { needs: [{ check: "aiManager" }] },
  "GET /ai-ops/insights": { needs: [{ check: "aiManager" }], why: "money figures only with invoices.view and expenses.view" },
  "GET /ai-ops/rules": { needs: [{ check: "aiManager" }] },
  "POST /ai-ops/rules": { needs: [{ check: "aiManager" }] },
  "PATCH /ai-ops/rules/:id": { needs: [{ check: "aiManager" }] },
  "POST /ai-ops/rules/evaluate": { needs: [{ check: "aiManager" }] },
  "DELETE /ai-ops/rules/:id": { needs: [{ check: "aiManager" }] },
};

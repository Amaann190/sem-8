# API notes

[Back to the README](../README.md)

The full API is described in [`lib/api-spec/openapi.yaml`](../lib/api-spec/openapi.yaml). This page explains behaviour that is easy to miss. The [data model](data-model.md) describes the tables behind the API, and [Known limitations](known-limitations.md) lists what it does not do.

## List endpoints and paging

The list endpoints for clients, projects, proposals, quotations, purchase orders, vendors, tasks, invoices and leads return everything by default. Send `limit` (1 to 200) and optionally `offset` (or 1-based `page`) to get one page; the total comes back in the `X-Total-Count` response header. Tasks also accept `projectId`, `subprojectId`, `assigneeId` and `clientId` filters, projects and proposals accept `clientId`, invoices accept `clientId` and `status`.

## Invoice PDF and Excel export

The Excel export (`/api/invoices/:id/excel`) is built in Node (exceljs) and prints every line. The PDF export needs `python3` with Playwright and Chromium (`PLAYWRIGHT_PYTHON` selects the interpreter); without them, or when the queue is full, the API answers with a printable HTML page instead. `PDF_MAX_CONCURRENCY` (default 2) and `PDF_MAX_QUEUE` (default 20) bound how many PDF renders run at once. The Docker image does not include Python, so PDFs there fall back to HTML unless you add it.

## AI calendar generation

`POST /api/ai/generate-calendar` answers 503 when no AI key is set and 502 (nothing saved) when the AI call fails or returns something unusable; it never saves placeholder posts.

## Lean lists

The client, project, task and invoice lists accept `?fields=id,name,status` and return only those top-level keys (plus `id`); without it the rows are unchanged. `GET /api/attendance` accepts the same optional paging as the other lists plus `from` / `to` (`YYYY-MM-DD`) next to `month`. To load one project's tasks or one client's projects and invoices, use the `projectId` / `clientId` filters instead of loading the whole list and filtering in the browser.

## Password reset

There is no email flow. A user with `users.manage` calls `POST /api/users/:id/reset-password` (a Super Admin is required for Super Admin, admin-class and delegated-admin accounts; never for yourself). The response carries a random temporary password exactly once; the user is signed out everywhere and flagged `mustChangePassword`. The password is not logged or audited.

## Payroll

Pay is gross, minus loss of pay, plus approved overtime. Statutory deductions (PF/ESI/PT/TDS) are not calculated, and payslips, the payroll summary (`notes` array) and the payslip API say so. The full rules are in the [decision log](decisions.md#payroll-and-gst-rules).

# API notes

[Back to the README](../README.md)

The full API is described in [`lib/api-spec/openapi.yaml`](../lib/api-spec/openapi.yaml). This page explains behaviour that is easy to miss. The [data model](data-model.md) describes the tables behind the API, and [Known limitations](known-limitations.md) lists what it does not do.

## Request bodies

A JSON body is checked against `openapi.yaml` before the route uses it. If a required field is missing or a value has the wrong type, the API answers 400 `VALIDATION_ERROR`. `field` names the first wrong field and `details` lists the first 20 problems, each with `path`, `message` and `code`.

- **Order.** Sign-in and permissions are checked before the body, so 401 and most 403 answers come first. Rules inside a route come after the body check: an unknown id (404), a conflict (409) or a record the caller may not touch (403).
- **Exact types.** Send numbers as JSON numbers (`12`, not `"12"`) and yes/no values as `true` or `false`. A few fields also accept text, and the file says which. Send `null` only where the file allows it; otherwise leave the field out.
- **Fields the file does not list.** The check neither refuses nor removes them. Some routes use such a field, for example `title` on a content post. The other routes ignore it.
- **More checks in the route.** The route still checks what a value means, such as a date, an id or an allowed word. These answers often have another code, for example `BAD_REQUEST`, `INVALID_VALUE` or `REASON_REQUIRED`. Some content routes also answer `VALIDATION_ERROR` here, but without `details`.
- **Two fields with fixed words.** The `status` for `PATCH /api/projects/requests/:requestId/status` and the `decision` for `POST /api/approvals/:id/decide` must be one of the words in the file, in capitals. The body check refuses anything else.
- **Bodies that are not checked this way.** The two file uploads send a form, not JSON. `POST /api/attendance/check-in` reads an optional `workMode` and `locationNote`, which the file mentions only in the description of the route.

Some fields are written only by the server. A body may hold them, but they are ignored. The most important ones:

| Request | Ignored fields |
| --- | --- |
| Create or edit a task | `createdBy`, `updatedBy`, `updatedAt`, `deletedAt`, `deletedBy` |
| Create a task, if the caller is not a manager and does not have both the Projects and the Tasks module | also `approvedBy`, `approvedAt`, `managerApprovedBy`, `managerApprovedAt`, `rejectionReason` |
| Create a project | `activityTimeline` |
| Create or edit a lead | `convertedClientId`, which only the conversion sets |
| Create or edit a proposal | `selectedTierId` and `selectedAddOnIds`, which only the client's acceptance sets, and `updatedAt` |
| `PATCH /api/settings` | `telegramUpdateOffset`, `updatedAt` |

There is one exception: a person who edits their own pending task request gets 403 for any field other than those a request may change.

`PUT /api/roles/:id/permissions` replaces the whole list and needs `permissions` in the body. To remove every permission of a role, send an empty list.

## List endpoints and paging

The list endpoints for clients, projects, proposals, quotations, purchase orders, vendors, tasks, invoices and leads return everything by default. Send `limit` (1 to 200) and optionally `offset` (or 1-based `page`) to get one page; the total comes back in the `X-Total-Count` response header. Tasks also accept `projectId`, `subprojectId`, `assigneeId` and `clientId` filters, projects and proposals accept `clientId`, invoices accept `clientId` and `status`.

The content posts and meetings lists work the same way, but send `X-Total-Count` only when `limit`, `offset` or `page` is in the request. `offset` or `page` without `limit` still returns every row from the start. More options for these lists and for notifications:

- **`GET /api/content-posts`** accepts `queue=mine`, which returns the posts the employee content page can show: the caller's own posts, plus everybody's posts that are waiting for a shoot or in production. Any other value of `queue` answers 400. It also accepts `fields`; see [Lean lists](#lean-lists).
- **`GET /api/content-posts/clients`** returns the id, name, status and category of each client that has posts. Clients that are not active are included and deleted clients are not. It needs the `content.view` permission.
- **`GET /api/meetings`** accepts `from` and `to` (`YYYY-MM-DD`). Both days are included, are Indian time and are compared with the start of the meeting. An invalid date answers 400.
- **`GET /api/notifications`** returns the latest 100 rows unless `limit` (at most 200) is sent. `withTotal=false` leaves out the total count and the `X-Total-Count` header. The body stays the same.

## Invoice PDF and Excel export

The Excel export (`/api/invoices/:id/excel`) is built in Node (exceljs) and prints every line. The PDF export needs `python3` with Playwright and Chromium (`PLAYWRIGHT_PYTHON` selects the interpreter); without them, or when the queue is full, the API answers with a printable HTML page instead. `PDF_MAX_CONCURRENCY` (default 2) and `PDF_MAX_QUEUE` (default 20) bound how many PDF renders run at once. The Docker image does not include Python, so PDFs there fall back to HTML unless you add it.

## AI calendar generation

`POST /api/ai/generate-calendar` answers 503 when no AI key is set and 502 (nothing saved) when the AI call fails or returns something unusable; it never saves placeholder posts.

## Lean lists

The client, project, task, invoice and content post lists accept `?fields=id,name,status` and return only those top-level keys (plus `id`); without it the rows are unchanged. Do not fill an edit form from rows loaded this way, because the missing fields would look empty. `GET /api/attendance` accepts the same optional paging as the other lists plus `from` / `to` (`YYYY-MM-DD`) next to `month`. To load one project's tasks or one client's projects and invoices, use the `projectId` / `clientId` filters instead of loading the whole list and filtering in the browser.

## Changes made at the same moment

A content post carries a `version` number. Send the one you loaded with an edit, an approval or a rejection, in the app or through a client's share link. If the post has changed since, the API answers 409 `VERSION_CONFLICT` and saves nothing: load the post again, then repeat the request. `batch-approve` takes `versions` by post id, skips the posts that changed and lists them in `changed`. If no post could be approved, it answers 409 instead; any posts that changed are then listed in the error details. Two requests check first whether the post is still in review: if it is not, a share link answers 409 `CONFLICT`, and `batch-approve` lists the post only in `skipped`. Approving or rejecting a single post in the app checks the version first. A request without a version is not checked.

409 `CONFLICT` with the text "Please try again" means that the database stopped the request because another one was changing the same records. The step that clashed was undone. Load the record again, then repeat the request if the change is missing.

## Password reset

There is no email flow. A user with `users.manage` calls `POST /api/users/:id/reset-password` (a Super Admin is required for Super Admin, admin-class and delegated-admin accounts, and for anyone who has access that the caller does not have; never for yourself). The response carries a random temporary password exactly once; the user is signed out everywhere and flagged `mustChangePassword`. The password is not logged or audited.

## Payroll

Pay is gross, minus loss of pay, plus approved overtime. Statutory deductions (PF/ESI/PT/TDS) are not calculated, and payslips, the payroll summary (`notes` array) and the payslip API say so. A finalized payslip keeps the IFSC, the PAN and the last four characters of the bank account it was finalized with; later changes to the employee do not alter it. A payslip finalized before this was added shows the current details. The full rules are in the [decision log](decisions.md#payroll-and-gst-rules).

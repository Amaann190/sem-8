# Known limitations

[Back to the README](../README.md)

This page lists what Agency OS does not do, or does only partly. Every item was checked against the code at commit d421135.

Each entry says what is limited, why it was left that way, and what to do about it. "Reason not recorded" means the project notes do not give one.

## Decisions by the project owners

### Payroll does not calculate statutory deductions

- **Limit:** Payroll does not calculate PF, ESI, professional tax or TDS. Net pay is the monthly salary minus loss of pay plus approved overtime.
- **Why:** The project owners decided this. Reason not recorded.
- **What to do:** Work out these deductions outside the app before paying salaries. The payroll page and every payslip carry a note that says so.

### Agency OS runs on one server

- **Limit:** Rate limits are counted in the server's memory and uploaded files are kept on its disk, so two servers would not share either.
- **Why:** The project owners chose a single server. A shared store and object storage would be needed for more.
- **What to do:** Run one server with a persistent disk, and use a larger machine if you need capacity. See [Scaling: one server](deployment.md#scaling-one-server).

### Old secrets remain in the git history

- **Limit:** Earlier commits contain an exposed database password fragment and a well-known default administrator password.
- **Why:** The project owners decided not to rewrite the history.
- **What to do:** Change every password and secret in the [security checklist](security.md#security-checklist-for-the-repo-owner). The code cannot show whether this has been done.

### There is no password reset by email

- **Limit:** A user who forgets a password cannot reset it alone.
- **Why:** The app has no email service.
- **What to do:** Ask an administrator to reset it. The app shows a temporary password once, and the user must change it at the next sign-in. See [Password reset](api.md#password-reset).

## Finance

### The database check on document totals may be missing on an old database

- **Limit:** The database normally refuses an invoice, quotation or purchase order whose total does not match its parts. On an upgraded database that already holds such a row, the check is skipped.
- **Why:** Enforcing it would have blocked the upgrade or forced a change to existing financial records.
- **What to do:** Read the migration log for a warning after an upgrade, then correct the rows it names. The server still calculates the totals of every new document.

### Line items are stored twice

- **Limit:** Invoices, quotations and purchase orders keep their lines in item tables and also in an older `line_items` column.
- **Why:** The column was kept so that older documents stay readable.
- **What to do:** Nothing in daily use. For your own database queries, read the item tables.

### Three finance tables are not used

- **Limit:** `proforma_invoices`, `supplier_bills` and `supplier_bill_payments` exist in the database, but no screen or API route uses them. The app cannot record supplier bills or payments to suppliers.
- **Why:** Removing tables was left for the project owners to decide.
- **What to do:** Create proformas on the invoices page, which stores them as a type of invoice. Track supplier payments outside the app.

## HR and payroll

### Leave is counted in whole days

- **Limit:** Leave balances are whole numbers, so an employee cannot request half a day of leave.
- **Why:** Reason not recorded.
- **What to do:** An employee who checks in after the half-day cutoff time is marked as a half day automatically, and payroll deducts half a day of pay. If someone works only the morning, adjust the pay outside the app, because attendance has no screen for correcting a day by hand.

### Leave and attendance dates are stored as text

- **Limit:** These dates, and some yes/no values, are stored as text instead of proper date and true/false columns.
- **Why:** Existing queries compare them as text, so changing the type was judged risky. The database checks their format instead.
- **What to do:** Nothing in daily use. A developer must write these dates as `YYYY-MM-DD`.

## Content and scheduling

### The app does not post to social networks

- **Limit:** "Publishing" records that a person has posted the content. A quick-post page for several platforms exists in the code but is switched off. Its API request only creates scheduled entries in the calendar, without the approval steps.
- **Why:** The app has no connection to any social network and stores no access tokens for them.
- **What to do:** Post the content on the network yourself, then record the link and proof in the app.

### Shoots can be recorded in two places

- **Limit:** A shoot can be a record on the shoots page or a specially marked meeting. Each side checks for double-booked crew only among its own records.
- **Why:** Merging them would need a data migration and a rework of the meetings screen.
- **What to do:** Agree on one place for shoots, and check the other before booking crew.

## Access and privacy

### An inactive account gets two different error codes

- **Limit:** A deactivated user is refused with status 403 when signing in, but with status 401 on other requests.
- **Why:** Reason not recorded. Access is refused in both cases.
- **What to do:** Nothing for users. A developer who calls the API should treat both as "no access".

### Client activity entries can be deleted

- **Limit:** Anyone who may edit a client can delete entries from that client's activity timeline.
- **Why:** Reason not recorded.
- **What to do:** Do not use the timeline as evidence. The separate audit log has no delete function in the app.

### Sensitive fields are not encrypted one by one

- **Limit:** Bank account numbers, IFSC codes, PAN numbers and share-link tokens are stored as plain text in the database. Passwords are hashed.
- **Why:** Reason not recorded.
- **What to do:** Limit who can reach the database, use a host that encrypts disks and backups, and replace a share link if it reaches the wrong person.

### Permissions are stored in two systems

- **Limit:** A user's access depends on older fields on the user record (role, system role, allowed modules, delegated administrator) and on the newer role and permission tables.
- **Why:** Merging them was left for the project owners to decide.
- **What to do:** After changing someone's access, check what they can see. The [data model](data-model.md#access) describes both parts.

## Data and performance

### Lists load everything unless a page is requested

- **Limit:** Most list requests return every row, and several screens and dashboards load the whole list. Permissions are also read again on each request.
- **Why:** Some screens filter and count in the browser, so a hidden cap would give wrong counts. A permission cache could let a removed permission keep working for a while.
- **What to do:** Expect slower screens as the data grows to many thousands of rows. API users should send `limit` and `offset`; see [List endpoints and paging](api.md#list-endpoints-and-paging).

### Some links between records are not enforced by the database

- **Limit:** Extra project and task assignees, and shoot crew, are stored as lists of user ids. Attachments and approvals point to a record by type and id. The database cannot check any of these.
- **Why:** Changing them would need new tables and a data migration.
- **What to do:** Do not delete rows directly in the database, because that can leave links to records that no longer exist.

### The content table is very wide

- **Limit:** One table, `content_posts`, holds the script, media, approvals and publishing details of a post, including several lists stored as JSON.
- **Why:** Splitting it was left for the project owners to decide.
- **What to do:** Nothing in daily use. Reports that query the database directly must unpack the JSON lists.

## Platform and code quality

### The API code is not type-checked strictly

- **Limit:** The API server compiles with TypeScript's strict checks turned off, and two route files (`content.ts` and `workReports.ts`) are over 1,800 lines each.
- **Why:** Turning the checks on needs a large clean-up across the API.
- **What to do:** Developers should run the test suite after every change and not rely on the compiler alone.

### The web app mixes component styles

- **Limit:** It uses two libraries for basic components (Radix and Base UI), both native and custom dropdowns, and two file-naming styles.
- **Why:** The differences are internal, so they were left.
- **What to do:** Nothing for users. Developers should copy the pattern used by nearby files.

### A few numbers are formatted differently

- **Limit:** Some amounts on the lead, vendor and report screens use their own formatting instead of the shared function, so digit grouping can depend on the browser's language.
- **Why:** Reason not recorded.
- **What to do:** Nothing; the values themselves are correct.

### Screens have few automated tests

- **Limit:** The tests cover the API, the calculations and a few components. No test opens a whole page or clicks through the app in a browser.
- **Why:** Reason not recorded.
- **What to do:** Check the main screens by hand before a release.

### The Excel library brings in old packages

- **Limit:** The Excel export library (`exceljs`) depends on outdated versions of `archiver` and `glob`.
- **Why:** The project uses the library as published, and these packages come with it.
- **What to do:** Run `npm audit` from time to time and update `exceljs` when a new version replaces them.

### Search engines are discouraged but not blocked

- **Limit:** The app's page asks search engines not to index it, but `robots.txt` still allows every crawler.
- **Why:** Reason not recorded.
- **What to do:** Do not post client share links in public places. Anyone who has a working link can open it.

## Found while writing this page

These points were not in the project's earlier review notes. They come from reading the code at the same commit, so no reason is recorded for any of them.

### Recording a publication does not check approvals

- **Limit:** A post can be marked as published once its final file is uploaded and proof is given, even if it was never approved. Scheduling a post does check both approvals, and a client can only review a post that the manager has approved.
- **What to do:** Check the approval status before posting.

### Some records are deleted permanently

- **Limit:** Projects, leads, unsigned proposals, content posts, meetings and shoots are removed for good. A proposal that the client has signed cannot be deleted. Clients, users, tasks and money documents are only hidden.
- **What to do:** Prefer a closed or cancelled status to deletion, and keep database backups.

### There are no credit notes

- **Limit:** An issued invoice can only be cancelled, and only when no payments are recorded against it.
- **What to do:** Reverse the payments, cancel the invoice and issue a new one. Prepare a credit note outside the app if you need one.

### The proposals pages are switched off

- **Limit:** The API supports proposals and client signatures, but the setting that shows proposals in the web app (`ENABLE_PROPOSALS`) is off.
- **What to do:** Use quotations. A developer can turn the setting on in `artifacts/agency-os/src/lib/constants.ts`.

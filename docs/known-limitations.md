# Known limitations

[Back to the README](../README.md)

This page lists what Agency OS does not do, or does only partly. The items about attendance, leave, payroll, content, client links, uploaded files, list loading, closing forms and screen tests were written or checked again on 2026-12-29. Every other item was checked against the code at commit d421135.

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
- **What to do:** Ask an administrator to reset it. For a person with more access than that administrator, only a Super Admin can. The app shows a temporary password once, and the user must change it at the next sign-in. See [Password reset](api.md#password-reset).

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
- **What to do:** An employee who checks in after the half-day cutoff time is marked as a half day automatically, and payroll deducts half a day of pay. If someone works only the morning, a person who manages attendance can correct that day to "Half day" on the Attendance page, or the employee can ask for it there. Do this before the month's payroll is finalized.

### A late check-in on a day of paid leave costs half a day of pay

- **Limit:** Checking in ends the leave for that day. After the half-day cutoff time a working day counts as a half day, so the leave day goes back to the balance but half a day of pay is lost. The page says so before the check-in.
- **Why:** The normal check-in rules apply to that day too. Left for the project owners to decide.
- **What to do:** Stay on leave if you start late. If the day should count as a full day, a person who manages attendance can correct it to "Present".

### Cancelling leave also ends today's leave

- **Limit:** Cancelling approved leave that is already running frees today as well, even in the evening. Unless the employee checks in, today then counts as an absence without pay. The question before cancelling says so.
- **Why:** Today counts as a day that has not passed. Left for the project owners to decide.
- **What to do:** To keep today as leave, choose "Cut short" with today as the last day. If today is the last day of the leave, do not cancel it.

### A correction cannot turn a day back into leave

- **Limit:** If a day inside approved leave was wrongly recorded as worked, a correction can mark it absent. It then becomes an absence without pay, not a day of leave.
- **Why:** A correction can only set present, half day or absent. Left for the project owners to decide.
- **What to do:** Correct the day to "Absent". The employee then applies for leave for that one day, and someone approves it before the month's payroll is finalized.

### Changing a holiday does not adjust approved leave

- **Limit:** When a holiday is added or deleted on a date inside approved leave, the leave balance and the days charged stay as they were.
- **Why:** The project lead chose not to change balances automatically. The project owners can change this.
- **What to do:** Read the notice on the Holidays card, which says how many approved requests include the date. If a balance is wrong and the leave has not started, cancel the leave and apply for it again.

### Nobody can correct the attendance of the only attendance manager

- **Limit:** Nobody can approve their own correction request or correct their own day. If only one person may manage attendance, that person's days cannot be corrected.
- **Why:** The project owners decided that nobody decides on their own request.
- **What to do:** Give a second person the right to manage attendance.

### Attendance corrections have no date limit

- **Limit:** A correction can be for any past day, however long ago, as long as payroll for that month is not finalized.
- **Why:** Left for the project owners to decide.
- **What to do:** Finalize each month's payroll, which locks its days.

### A corrected day without a check-in time may not pay someone who has left

- **Limit:** An inactive employee is part of a month's payroll only if the month has a check-in time or approved leave for them. A correction that sets only the status does not add them.
- **Why:** Reason not recorded.
- **What to do:** Give the check-in time in the correction. Make all corrections before you delete the account, because the days of a deleted account can no longer be corrected.

### Bank details of managers need a Super Admin

- **Limit:** HR and other payroll managers cannot enter the bank account, IFSC or PAN of someone with a manager-level role or admin access. They can enter their own.
- **Why:** These accounts can be changed only by a Super Admin elsewhere in the app too. The project owners can loosen this.
- **What to do:** Ask a Super Admin to enter them.

### Older finalized payslips show the current bank details

- **Limit:** Finalizing a month now saves the bank account (last four characters), IFSC and PAN with each payslip. A payslip finalized before this was added shows the employee's current details instead.
- **Why:** The old payslips did not store these details.
- **What to do:** Do not use the bank details on an old payslip as proof of where the money went. The amounts are the saved ones.

### Some people who may approve leave are not notified

- **Limit:** Someone who may approve leave only through a personal permission or an extra role can decide on leave requests but gets no notification about them, unless their main role is Super Admin, Admin, Manager or Account Manager. This includes some other manager-level roles, such as HR, when the Leaves module is not set on their account.
- **Why:** Reason not recorded.
- **What to do:** Ask them to check the Leaves page regularly.

### Leave and attendance dates are stored as text

- **Limit:** These dates, and some yes/no values, are stored as text instead of proper date and true/false columns.
- **Why:** Existing queries compare them as text, so changing the type was judged risky. The database checks their format instead.
- **What to do:** Nothing in daily use. A developer must write these dates as `YYYY-MM-DD`.

## Content and scheduling

### The app does not post to social networks

- **Limit:** "Publishing" records that a person has posted the content. A quick-post page for several platforms exists in the code but is switched off. Its API request only adds posts to the calendar, in review and not yet approved.
- **Why:** The app has no connection to any social network and stores no access tokens for them.
- **What to do:** Post the content on the network yourself, then record the link and proof in the app.

### Shoots can be recorded in two places

- **Limit:** A shoot can be a record on the shoots page or a specially marked meeting. Each side checks for double-booked crew only among its own records.
- **Why:** Merging them would need a data migration and a rework of the meetings screen.
- **What to do:** Agree on one place for shoots, and check the other before booking crew.

### Some changes to an approved post are not reviewed again

- **Limit:** Changing the creative, the client or an existing caption takes the approval back. A caption that is written for the first time after approval, the title, the script, the idea text, the cover image, the platform and the post type do not. The caption of a published post can still be edited too.
- **Why:** Left for the project owners to decide.
- **What to do:** Fill in all of these before you send the post for review.

### The two ways to mark a post as published ask for different things

- **Limit:** Both ways need the approval of the manager and the client. "Done" or a status change in the post form needs a manager or the post's assigned publisher, and asks for no final file or proof. The "Publish & Live Proof" form needs the final file, the account, a link and proof, but anyone who may edit content or publish can use it.
- **Why:** Left for the project owners to decide.
- **What to do:** Use the "Publish & Live Proof" form. A link and proof can also be added after "Done".

### A post cannot be cancelled, and publishing cannot be undone

- **Limit:** No action cancels a post. A post that was marked as published by mistake cannot be moved back to an earlier stage.
- **Why:** Left for the project owners to decide.
- **What to do:** Before publishing, move the post back to a production stage and remove its date. For a mistake after that, a manager can delete the post and create it again.

### A post can disappear from the client's calendar during rework

- **Limit:** After a client asks for changes or rejects a post, it stays on the shared calendar and in the portal while it is in production. If the team moves it to the script, shoot or design stage, the client does not see it until it is back in production or in review. If a manager sends it back for revision, the client does not see it until it is in review again.
- **Why:** Clients do not see the internal production stages. Left for the project owners to decide.
- **What to do:** Tell the client when a larger rework starts.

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
- **What to do:** Limit who can reach the database, use a host that encrypts disks and backups, and replace or turn off a client link if it reaches the wrong person. The portal link and the shared calendar link are separate.

### Permissions are stored in two systems

- **Limit:** A user's access depends on older fields on the user record (role, system role, allowed modules, delegated administrator) and on the newer role and permission tables.
- **Why:** Merging them was left for the project owners to decide.
- **What to do:** After changing someone's access, check what they can see. The [data model](data-model.md#access) describes both parts.

## Data and performance

### Lists load everything unless a page is requested

- **Limit:** Most list requests return every row unless the caller asks for a page. These screens still load whole lists:
  - The main content page loads every column of its posts: one month in the calendar view, all months in the other views.
  - The task, project, client, lead and purchase order screens load all their rows, 200 at a time.
  - The Meetings screen loads all meetings when it opens.
  - Some dashboard and report figures are added up on the server from all matching rows.

  Permissions are also read again on each request.
- **Why:** Some screens filter, count and edit from the loaded rows, so a hidden cap would give wrong counts and missing columns would show as empty fields in the edit form. A permission cache could let a removed permission keep working for a while.
- **What to do:** Expect slower screens as the data grows to many thousands of rows. API users should send `limit` and `offset`; see [List endpoints and paging](api.md#list-endpoints-and-paging).

### Older meetings are not refreshed every minute

- **Limit:** The Meetings screen refreshes every minute only the meetings that start 30 days ago or later. If someone else changes an older meeting, or renames its client or project, an open screen keeps showing the old details. A meeting that someone else moves to a date more than 30 days ago disappears from an open screen until the older part is read again.
- **Why:** The list of older meetings only grows, so it is not requested again every minute.
- **What to do:** Leave the Meetings screen and open it again, or reload the page, to see the current details. Saving or deleting a meeting, changing its status, or opening a meeting notification also refreshes the older part.

### Some links between records are not enforced by the database

- **Limit:** Extra project and task assignees, and shoot crew, are stored as lists of user ids. Attachments and approvals point to a record by type and id. The database cannot check any of these.
- **Why:** Changing them would need new tables and a data migration.
- **What to do:** Do not delete rows directly in the database, because that can leave links to records that no longer exist.

### Some uploaded files stay on the disk for good

- **Limit:** Deleting an attachment removes its file from storage about 30 seconds later, if nothing else uses it. If the server stops before that, or the search for other uses takes longer than 10 seconds, the file stays and nothing tries again. Deleting a whole task or post, or replacing a post's creative, does not remove any file.
- **Why:** When in doubt the app keeps the file, because losing one that is still shown is worse than keeping one that is not. No retry was built.
- **What to do:** Nothing in daily use. Allow some spare disk space. If a file must go, check in the server log that it was removed.

### The content table is very wide

- **Limit:** One table, `content_posts`, holds the script, media, approvals and publishing details of a post, including several lists stored as JSON.
- **Why:** Splitting it was left for the project owners to decide.
- **What to do:** Nothing in daily use. Reports that query the database directly must unpack the JSON lists.

## Platform and code quality

### The API code is type-checked without null checks

- **Limit:** The API server compiles without TypeScript's null checks, so the compiler does not say where a missing value would break something. Two route files (`content.ts` and `workReports.ts`) are over 1,800 lines each.
- **Why:** Turning them on needs a large clean-up across the API. Values without any type have been refused since the end of December 2026.
- **What to do:** Developers should run the test suite after every change and not rely on the compiler alone.

### The web app mixes component styles

- **Limit:** It uses two libraries for basic components (Radix and Base UI), both native and custom dropdowns, and two file-naming styles.
- **Why:** The differences are internal, so they were left.
- **What to do:** Nothing for users. Developers should copy the pattern used by nearby files.

### Not every form asks before it closes

- **Limit:** The forms for clients, leads, projects, meetings, tasks, content posts, ideas, work reports, attendance corrections and pay details ask before typed work is lost. Other forms, such as those for expenses, vendors, leave requests and subprojects, the reason for rejecting a task, and the "Create New Project" form on the employee Projects page, close without asking. In most forms the form's own Cancel button does not ask.
- **Why:** Reason not recorded.
- **What to do:** Save before you close a form.

### A few numbers are formatted differently

- **Limit:** Some amounts on the lead, vendor and report screens use their own formatting instead of the shared function, so digit grouping can depend on the browser's language.
- **Why:** Reason not recorded.
- **What to do:** Nothing; the values themselves are correct.

### Screens have few automated tests

- **Limit:** The tests cover the API, the calculations, some components and a few whole pages, such as attendance, leaves, content and the client's calendar. The page tests run in a simulated browser with prepared server answers. The tests in a real browser open every page in the menu, but they fill in and save only a few forms, such as those for a task, an invoice, a payment and a client's idea.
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

### Some records are deleted permanently

- **Limit:** Projects, leads, unsigned proposals, content posts, meetings, shoots and attachments are removed for good. The file of a deleted attachment goes too, unless something else still uses it. A proposal that the client has signed cannot be deleted. Clients, users, tasks and money documents are only hidden.
- **What to do:** Prefer a closed or cancelled status to deletion, and keep database backups.

### There are no credit notes

- **Limit:** An issued invoice can only be cancelled, and only when no payments are recorded against it.
- **What to do:** Reverse the payments, cancel the invoice and issue a new one. Prepare a credit note outside the app if you need one.

### The proposals pages are switched off

- **Limit:** The API supports proposals and client signatures, but the setting that shows proposals in the web app (`ENABLE_PROPOSALS`) is off.
- **What to do:** Use quotations. A developer can turn the setting on in `artifacts/agency-os/src/lib/constants.ts`.

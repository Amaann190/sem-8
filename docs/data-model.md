# Data model

[Back to the README](../README.md)

Agency OS keeps its data in one PostgreSQL database with 82 tables. The table definitions are in `lib/db/src/schema/`. This page was checked against commit `9043098` (Phase 2, 2026-12-29).

The diagrams show the core tables and their key columns, not every column. A line between two tables always means a foreign key. In a line such as `clients ||--o{ projects`, one client has any number of projects. `|o` in place of `||` means the link may be empty. `PK` marks a primary key, `FK` a foreign key and `UK` a unique column.

- [Sales](#sales)
- [Delivery](#delivery)
- [Finance](#finance)
- [HR and payroll](#hr-and-payroll)
- [Access](#access)
- [How money is stored](#how-money-is-stored)
- [Content approval](#content-approval)
- [Sign-in and session refresh](#sign-in-and-session-refresh)
- [All tables](#all-tables)

## Sales

A lead moves through sales stages and, when it is won, is linked to the client it became. Quotations and proposals are written for a client. An accepted quotation can be converted to an invoice, and the quotation keeps the invoice's id. When a client signs a proposal that has a value, the server also creates an approved quotation. No column links that quotation to its proposal; only its notes mention the proposal's title. The token of a client's portal link is in `clients.portal_token`; turning the link off empties it.

```mermaid
erDiagram
    clients |o--o{ leads : "became"
    leads ||--o{ lead_contacts : "contact history"
    clients |o--o{ proposals : "offered to"
    proposals ||--o{ proposal_items : "contains"
    clients |o--o{ quotations : "quoted to"
    quotations ||--o{ quotation_items : "contains"
    invoices |o--o{ quotations : "converted to"
    leads {
        text id PK
        text stage
        text company_name
        numeric value
        text converted_client_id FK
    }
    lead_contacts {
        text id PK
        text lead_id FK
        text type
        text subject
    }
    clients {
        text id PK
        text company_name
        text status
        numeric monthly_retainer
        text assigned_to FK
        text portal_token UK
    }
    proposals {
        text id PK
        text client_id FK
        text status
        numeric value
        text share_token UK
        timestamptz signed_at
    }
    proposal_items {
        text id PK
        text proposal_id FK
        numeric qty
        numeric unit_price
        numeric total_price
    }
    quotations {
        text id PK
        text number
        text financial_year
        text client_id FK
        text status
        numeric subtotal
        numeric tax_amount
        numeric total
        text converted_invoice_id FK
    }
    quotation_items {
        text id PK
        text quotation_id FK
        numeric qty
        numeric unit_price
        numeric tax_percent
        numeric taxable_amount
    }
    invoices {
        text id PK
        text number
        text status
        numeric total
    }
```

## Delivery

Projects belong to clients and hold subprojects, milestones and tasks. A task can have subtasks. Content starts as an idea in a monthly plan; an approved idea is linked to a content post and a production task. Each uploaded version of the creative work is a row in `creative_versions`. Clients review posts through a link stored in `client_calendar_shares`.

Three links are not foreign keys, so the diagram leaves them out: extra assignees on projects and tasks, and the crew of a shoot. They are JSON lists of user ids. A shoot can also be stored as a meeting; see [Known limitations](known-limitations.md#shoots-can-be-recorded-in-two-places).

```mermaid
erDiagram
    clients |o--o{ projects : "commissioned by"
    projects ||--o{ subprojects : "split into"
    projects ||--o{ project_milestones : "tracked by"
    projects |o--o{ tasks : "groups"
    subprojects |o--o{ tasks : "groups"
    tasks |o--o{ tasks : "has subtasks"
    clients ||--o{ monthly_content_plans : "planned for"
    clients ||--o{ content_ideas : "proposed for"
    monthly_content_plans |o--o{ content_ideas : "collects"
    clients |o--o{ content_posts : "made for"
    content_ideas |o--o{ content_posts : "source of"
    tasks |o--o{ content_posts : "produced by"
    content_posts |o--o{ content_ideas : "promoted to"
    tasks |o--o{ content_ideas : "worked on in"
    content_posts ||--o{ creative_versions : "has versions"
    clients ||--o{ client_calendar_shares : "shared with"
    clients |o--o{ shoots : "filmed for"
    projects |o--o{ shoots : "schedules"
    clients |o--o{ meetings : "held with"
    projects |o--o{ meetings : "discusses"
    meetings ||--o{ meeting_attendees : "attended by"
    clients {
        text id PK
        text company_name
        text status
    }
    projects {
        text id PK
        text client_id FK
        text name
        text status
        timestamptz start_date
        timestamptz due_date
        text assigned_to FK
    }
    subprojects {
        text id PK
        text project_id FK
        text name
        text status
    }
    project_milestones {
        text id PK
        text project_id FK
        text title
        text status
        timestamptz due_date
    }
    tasks {
        text id PK
        text title
        text status
        text project_id FK
        text subproject_id FK
        text assignee_id FK
        text parent_id FK
        timestamptz due_date
        text approval_status
    }
    monthly_content_plans {
        text id PK
        text client_id FK
        text month
        text status
    }
    content_ideas {
        text id PK
        text client_id FK
        text plan_id FK
        text status
        text linked_content_post_id FK
        text linked_task_id FK
    }
    content_posts {
        text id PK
        text client_id FK
        text idea_id FK
        text linked_task_id FK
        text status
        text internal_approval_status
        text approval_status
        text scheduled_at
        text publishing_status
        integer version
    }
    creative_versions {
        text id PK
        text content_post_id FK
        integer version_number
        text approval_status
        boolean is_invalidated
    }
    client_calendar_shares {
        text id PK
        text client_id FK
        text share_token UK
        timestamptz expires_at
        text is_revoked
    }
    shoots {
        text id PK
        text client_id FK
        text project_id FK
        text shoot_date
        text status
    }
    meetings {
        text id PK
        text client_id FK
        text project_id FK
        text organizer_id FK
        timestamptz start_time
        text status
    }
    meeting_attendees {
        text id PK
        text meeting_id FK
        text user_id FK
        text status
    }
```

## Finance

Invoices belong to clients and have line items and payments. A payment records the amount received and any tax the client deducted (`tds_amount`). Proforma invoices are rows in `invoices` with their own `invoice_type`. Purchase orders go to vendors and may be linked to the client they were made for. Employees submit expenses, which a manager approves. An expense charged to a client keeps the invoice it is on in `billed_invoice_id`. This is separate from its status, which says whether the employee has been paid back. `finance_sequences` holds the last number used for each document type and financial year, so it has no link to another table.

```mermaid
erDiagram
    clients |o--o{ invoices : "billed to"
    invoices ||--o{ invoice_items : "contains"
    invoices ||--o{ payments : "paid by"
    vendors |o--o{ purchase_orders : "supplied by"
    clients |o--o{ purchase_orders : "bought for"
    purchase_orders ||--o{ purchase_order_items : "contains"
    users ||--o{ employee_expenses : "submitted by"
    users |o--o{ employee_expenses : "approved by"
    vendors |o--o{ employee_expenses : "spent with"
    clients |o--o{ employee_expenses : "spent for"
    projects |o--o{ employee_expenses : "spent on"
    invoices |o--o{ employee_expenses : "charged on"
    clients {
        text id PK
        text company_name
        text gstin
        text state
    }
    invoices {
        text id PK
        text number
        text financial_year
        text invoice_type
        text client_id FK
        text status
        text payment_status
        text invoice_date
        numeric subtotal
        numeric discount_amount
        numeric tax_amount
        numeric total
    }
    invoice_items {
        text id PK
        text invoice_id FK
        numeric qty
        numeric unit_price
        numeric tax_percent
        numeric taxable_amount
        numeric tax_amount
    }
    payments {
        text id PK
        text invoice_id FK
        numeric amount
        numeric tds_amount
        timestamptz payment_date
        text status
    }
    vendors {
        text id PK
        text name
        text gstin
        boolean is_active
    }
    purchase_orders {
        text id PK
        text number
        text financial_year
        text vendor_id FK
        text client_id FK
        text status
        text order_date
        text receipt_date
        numeric tax_amount
        numeric total
        text itc_eligible
    }
    purchase_order_items {
        text id PK
        text purchase_order_id FK
        numeric qty
        numeric unit_price
        numeric tax_percent
        numeric taxable_amount
    }
    employee_expenses {
        text id PK
        text user_id FK
        text vendor_id FK
        text client_id FK
        text project_id FK
        text status
        text spend_date
        numeric amount
        numeric tax_amount
        text approved_by FK
        text billed_invoice_id FK
    }
    users {
        text id PK
        text name
        text role
    }
    projects {
        text id PK
        text name
        text status
    }
    finance_sequences {
        text id PK
        integer last_value
    }
```

## HR and payroll

Each person is a row in `users`. The `employees` table adds job details such as the employee code and joining date. Payroll reads the salary only from `users.monthly_salary`; the `salary` column in `employees` is no longer used. Attendance has one row per person per day and carries the overtime claim and its approval. Finalizing a month creates one `payroll_runs` row and one payslip per person. `holidays` has no foreign key; payroll matches it by date.

Bank account, IFSC and PAN are plain text columns of `users`. A finalized payslip keeps its own copy in `payslips.detail`, under `identifiers`: the IFSC, the PAN and the last four characters of the account number. A payslip that was finalized before this copy existed shows the current details.

Each row of `attendance_corrections` is one correction of one day. It is either a request by the employee or a direct correction by a manager, which is stored as `APPROVED` at once. The `requested_` columns for times and status hold what is asked for. An empty time means "leave as it is", except that `ABSENT` clears both times. An empty status keeps the status of a day that already counts as worked, unless the check-in time is corrected; otherwise the normal check-in rule sets it. `before` and `after` hold the day's values and are filled when the correction is applied. `before` stays empty if the day had no attendance row.

- The database checks that `date` has the form `YYYY-MM-DD`, that `status` is `PENDING`, `APPROVED`, `REJECTED` or `WITHDRAWN`, and that `requested_status` is empty, `PRESENT`, `HALF_DAY` or `ABSENT`.
- The unique index `attendance_corrections_one_pending_idx` allows one `PENDING` row per person and day. The other indexes are on `user_id` with `date`, on `status`, on `requested_by` and on `decided_by`.

A leave request is `PENDING`, `APPROVED`, `REJECTED` or `CANCELLED`. `days_charged` is empty until approval and then holds the leave days that still count. Requests approved before this column existed have no value; they count for every leave day they cover. Payroll reads the date range of an approved request, so a day that stops being leave is also taken out of that range:

| What happens | What the data looks like afterwards |
| --- | --- |
| The employee withdraws a pending request | `CANCELLED`, dates unchanged, `days_charged` still empty |
| Approved leave is cancelled before any day of it was taken | `CANCELLED`, dates unchanged, `days_charged` 0 |
| Leave is cut short, or cancelled after some of it was taken | Still `APPROVED`, with an earlier `end_date` |
| The first or last leave day is worked | Still `APPROVED`, with a later `start_date` or an earlier `end_date` |
| A leave day in the middle is worked | Two `APPROVED` requests, one on each side of that day; the later one keeps the id |
| The only leave day is worked | `CANCELLED`, dates unchanged, `days_charged` 0 |

Days that go back are taken off the used days in `leave_balances`; unpaid leave has no balance. `audit_logs` keeps the original dates and the number of days returned.

```mermaid
erDiagram
    users |o--o{ users : "manages"
    users ||--o| employees : "has profile"
    users |o--o{ employees : "manages"
    users ||--o{ attendance : "records"
    users |o--o{ attendance : "reviews overtime"
    users ||--o{ attendance_corrections : "has day corrected"
    users |o--o{ attendance_corrections : "requests"
    users |o--o{ attendance_corrections : "decides"
    users ||--o{ leave_requests : "requests"
    users |o--o{ leave_requests : "reviews"
    users ||--o{ leave_balances : "is allotted"
    users |o--o{ payroll_runs : "finalizes"
    payroll_runs ||--o{ payslips : "contains"
    users ||--o{ payslips : "is paid by"
    users {
        text id PK
        text name
        text role
        numeric monthly_salary
        text bank_account_no
        text bank_ifsc
        text pan_number
        text manager_id FK
        boolean is_active
    }
    employees {
        text id PK
        text user_id FK, UK
        text employee_code UK
        timestamptz joining_date
        text manager_id FK
    }
    attendance {
        text id PK
        text user_id FK
        text date
        text status
        timestamptz check_in_at
        timestamptz check_out_at
        integer overtime_min
        text overtime_status
        text overtime_approved_by FK
    }
    attendance_corrections {
        text id PK
        text user_id FK
        text date
        timestamptz requested_check_in_at
        timestamptz requested_check_out_at
        text requested_status
        text reason
        text requested_by FK
        text status
        text decided_by FK
        timestamptz decided_at
        text decision_note
        jsonb before
        jsonb after
        timestamptz created_at
    }
    leave_requests {
        text id PK
        text user_id FK
        leave_type type
        text start_date
        text end_date
        leave_status status
        integer days_charged
        text reviewed_by FK
    }
    leave_balances {
        text id PK
        text user_id FK
        integer year
        integer casual_used
        integer sick_used
        integer earned_used
    }
    holidays {
        text id PK
        text name
        date date UK
        boolean is_paid
    }
    payroll_runs {
        text id PK
        text month UK
        text status
        numeric total_gross
        numeric total_net
        text finalized_by FK
    }
    payslips {
        text id PK
        text run_id FK
        text user_id FK
        text month
        numeric monthly_salary
        numeric lop_days
        numeric lop_amount
        numeric overtime_pay
        numeric gross
        numeric net
        jsonb detail
    }
```

## Access

A user's rights come from two places. The older fields on `users` hold the role, the system role, the allowed modules and the delegated-administrator flag. The newer tables give a role a set of permissions, each with a scope such as `OWN`, `TEAM` or `ORG`. `user_permission_overrides` allows or denies one permission for one person.

There is no sessions table. Active refresh sessions are a JSON list in `users.refresh_sessions`, and raising `users.token_version` cancels every token of that user. `audit_logs` stores the ids of the person who acted and the affected user without foreign keys.

Besides administrative actions, `audit_logs` records:

- **Leave:** `LEAVE_WITHDRAWN`, `LEAVE_CANCELLED`, `LEAVE_CUT_SHORT` and `LEAVE_DAY_WORKED`.
- **Pay details:** `PAY_DETAILS_UPDATED`, with the values before and after. Account number and PAN keep only their last four characters.
- **Client portal links:** `PORTAL_LINK_CREATED`, `PORTAL_LINK_RENEWED` and `PORTAL_LINK_REVOKED`, with the client's name and never the token. No user is affected, so the row repeats the id of the person who acted.

An attendance correction has no action of its own there; its row in `attendance_corrections` is the record. If the corrected day is taken out of approved leave, `LEAVE_DAY_WORKED` is written as well.

```mermaid
erDiagram
    users ||--o{ user_roles : "is given"
    roles ||--o{ user_roles : "is given to"
    roles ||--o{ role_permissions : "grants"
    permissions ||--o{ role_permissions : "is granted by"
    users ||--o{ user_permission_overrides : "has exceptions"
    permissions ||--o{ user_permission_overrides : "is overridden by"
    users {
        text id PK
        text email UK
        text password_hash
        text role
        text system_role
        jsonb allowed_modules
        boolean is_delegated_admin
        integer token_version
        jsonb refresh_sessions
        boolean is_active
    }
    roles {
        text id PK
        text name UK
        boolean is_system
    }
    permissions {
        text id PK
        text code UK
        text module
        text action
    }
    user_roles {
        text user_id PK, FK
        text role_id PK, FK
    }
    role_permissions {
        text role_id PK, FK
        text permission_id PK, FK
        text scope
    }
    user_permission_overrides {
        text user_id PK, FK
        text permission_id PK, FK
        text scope
        text effect
    }
    audit_logs {
        text id PK
        text admin_user_id
        text target_user_id
        text action
        timestamptz created_at
    }
```

## How money is stored

`lib/db/src/schema/_money.ts` defines three column types:

| Type | Database type | Used for |
| --- | --- | --- |
| `money` | `numeric(14,2)` | Amounts in rupees and paise |
| `rate` | `numeric(6,3)` | Percentages, such as a GST rate |
| `qty` | `numeric(14,3)` | Quantities |

These are exact decimal types, so an amount is stored exactly as entered.

`lib/money` does the arithmetic. It converts amounts to whole paise and calculates with integers, which avoids floating-point errors. It rounds halves away from zero. A discount on a whole document is shared over its lines so that the shares add up exactly. The API and the web app use the same package. The API ignores totals sent by the browser and calculates them again.

The database adds a second check: the amounts on invoices, quotations and purchase orders cannot be negative, and the total must equal the subtotal minus the discount plus the tax. On an upgraded database the check on totals may be skipped; see [Known limitations](known-limitations.md#the-database-check-on-document-totals-may-be-missing-on-an-old-database). The [totals rule](decisions.md#record-13-one-totals-rule-for-invoices-quotations-and-purchase-orders) is in the decision log.

## Content approval

A post needs two approvals: one from a manager and one from the client. They are stored separately, in `internal_approval_status` and `approval_status`. The diagram shows the intended order.

```mermaid
sequenceDiagram
    actor Creator
    actor Manager
    actor Client
    participant API as Agency OS API
    participant DB as Database
    Creator->>API: Hand off the finished work for review
    API->>DB: status IN_REVIEW, internal_approval_status PENDING
    API-->>Manager: Notification
    alt Manager asks for a revision
        Manager->>API: Return the post for revision
        API->>DB: internal_approval_status CHANGES_REQUESTED, status back to a production stage
    else Manager approves
        Manager->>API: Give internal approval
        API->>DB: internal_approval_status APPROVED, approval_status PENDING
    end
    Manager->>API: Create the client share link
    API-->>Manager: Link with a random token
    Client->>API: Open the shared calendar
    API-->>Client: Calendar, with the posts that can be reviewed marked
    Note over Client,API: Only a post that is IN_REVIEW with internal approval can be decided
    alt Client approves
        Client->>API: Approve the post
        API->>DB: status ADMIN_APPROVED, approval_status APPROVED
    else Client asks for changes
        Client->>API: Request changes with a comment
        API->>DB: status PRODUCTION, approval_status NEEDS_CHANGES, linked task IN_PROGRESS
    else Client rejects
        Client->>API: Reject the post
        API->>DB: status PRODUCTION, approval_status REJECTED, linked task IN_PROGRESS
    end
    Manager->>API: Schedule the post
    API->>DB: status SCHEDULED if both approvals and a date exist
    Creator->>API: Upload the final file
    API->>DB: final_upload_status UPLOADED
    Creator->>API: Record the publication with link and proof
    API->>DB: status PUBLISHED, verification_status EMPLOYEE_REPORTED
    Manager->>API: Verify the publication
    API->>DB: status COMPLETED, verification_status SYSTEM_VERIFIED
```

- Changing the creative, an existing caption or the client after approval cancels the approvals and returns the post to `IN_REVIEW`. A final file that is not the approved creative does the same. The creative and the client of a published post cannot be changed.
- After a client asks for changes or rejects a post, the creator sends it for review again. Both approvals then start from the beginning.
- A manager can also record the client's approval inside the app.
- A person posts the content on the social network. The app only records it.
- The server enforces the order for client review, scheduling and publishing. A post can be scheduled or marked as published only when both approvals are `APPROVED`.
- `content_posts.version` goes up when the post changes; comments do not count. An edit, an approval or a rejection can send the version the person had on screen. If it is no longer the current one, the server refuses with status 409 and saves nothing.

## Sign-in and session refresh

The web app keeps a short-lived access token in memory. A longer-lived refresh token stays in a cookie that page scripts cannot read.

```mermaid
sequenceDiagram
    actor User
    participant Web as Web app
    participant API as Agency OS API
    participant DB as Database
    User->>Web: Enter email and password
    Web->>API: POST /api/auth/login
    API->>DB: Find the user by exact email and check the password hash
    API->>DB: Add a session to refresh_sessions
    API-->>Web: Access token in the body, refresh token in the aos_rt cookie
    Web->>API: Request with the access token
    API->>DB: Check that the user is active and token_version matches
    API-->>Web: Data
    Note over Web,API: The access token expires after 15 minutes by default
    Web->>API: Request with the expired token
    API-->>Web: 401
    Web->>API: POST /api/auth/refresh with the cookie and X-Requested-With header
    API->>DB: Lock the user row and find the session
    alt Current refresh token
        API->>DB: Replace the token id of the session
        API-->>Web: New access token and new cookie
        Web->>API: Repeat the original request once
        API-->>Web: Data
    else Previous token within 10 seconds
        API-->>Web: New access token, session kept
    else Older token used again
        API->>DB: Raise token_version and clear all sessions
        API-->>Web: 401, the user must sign in again
    end
    User->>Web: Sign out
    Web->>API: POST /api/auth/logout
    API->>DB: Remove this session
    API-->>Web: Clear the cookie
```

- The app also asks for a refresh when the page loads, because the access token is lost on reload.
- The 10-second allowance exists because two browser tabs can refresh at the same moment.
- Changing the password raises `token_version`, which signs out the user's other sessions.

## All tables

Four tables are marked "not used": they exist in the schema, but no API code reads or writes them.

### Sales and clients

| Table | Purpose |
| --- | --- |
| `leads` | Sales leads with stage, value and expected close date. |
| `lead_contacts` | Log of contacts made with a lead. |
| `clients` | Client companies, their contract details and portal link. |
| `client_lifecycle_events` | History of client status changes. |
| `activity_logs` | Activity timeline of a client. |
| `proposals` | Proposals with a share link and client signature. |
| `proposal_items` | Lines of a proposal. |
| `quotations` | Quotations sent to clients. |
| `quotation_items` | Lines of a quotation. |

### Projects and tasks

| Table | Purpose |
| --- | --- |
| `projects` | Client projects. |
| `subprojects` | Parts of a project. |
| `project_milestones` | Dated milestones of a project. |
| `project_requests` | Requests raised about a project. |
| `tasks` | Tasks and subtasks. |
| `task_checklists` | Checklist entries of a task. |
| `task_dependencies` | Which task must finish before another. |
| `task_events` | History of status and assignee changes on tasks. |
| `time_entries` | Time recorded on tasks and projects. |
| `meetings` | Meetings, and shoots recorded as meetings. |
| `meeting_attendees` | People invited to a meeting. |
| `shoots` | Planned shoots with date and crew. |

### Content

| Table | Purpose |
| --- | --- |
| `monthly_content_plans` | Monthly content targets for a client. |
| `content_ideas` | Content ideas and their review status. |
| `idea_references` | Reference material attached to an idea. |
| `content_posts` | Content posts, from draft to publication. |
| `creative_versions` | Uploaded versions of the creative work for a post. |
| `creative_file_comments` | Comments on a creative version. |
| `client_calendar_shares` | Share links to a client's content calendar. |
| `client_social_accounts` | Social media handles of a client. |
| `comments` | General comments on records. Not used. |

### Finance

| Table | Purpose |
| --- | --- |
| `invoices` | Tax invoices and proforma invoices. |
| `invoice_items` | Lines of an invoice. |
| `payments` | Payments received against invoices. |
| `vendors` | Vendors, freelancers and influencers. |
| `purchase_orders` | Purchase orders placed with vendors. |
| `purchase_order_items` | Lines of a purchase order. |
| `employee_expenses` | Expenses submitted by employees, and the client invoice each one was charged on. |
| `finance_sequences` | Last number used per document type and financial year. |
| `proforma_invoices` | Separate proforma records. Not used. |
| `supplier_bills` | Bills from suppliers. Not used. |
| `supplier_bill_payments` | Payments of supplier bills. Not used. |

### HR and payroll

| Table | Purpose |
| --- | --- |
| `employees` | Job details of a user. |
| `attendance` | Daily attendance and overtime. |
| `attendance_corrections` | Requested and direct corrections of an attendance day. |
| `leave_requests` | Leave requests, their review and later changes. |
| `leave_balances` | Yearly leave allowance and use per person. |
| `holidays` | Company holidays, paid or unpaid. |
| `payroll_runs` | Payroll state of each month. |
| `payslips` | Saved payslips of a finalized month. |
| `work_reports` | Work reports submitted by employees. |
| `work_report_versions` | Saved versions of a work report. |
| `work_report_audit_logs` | History of actions on a work report. |
| `work_report_reopen_requests` | Requests to reopen a work report. |

### Access and administration

| Table | Purpose |
| --- | --- |
| `users` | Accounts, sign-in data, salary, bank details and access fields. |
| `roles` | Named roles. |
| `permissions` | Permission codes. |
| `user_roles` | Roles given to users. |
| `role_permissions` | Permissions and scopes given to roles. |
| `user_permission_overrides` | Permissions allowed or denied for one user. |
| `audit_logs` | Record of administrative actions and of changes to leave, pay details and portal links. |
| `user_hidden_items` | Records a user has hidden from their own view. |
| `agency_settings` | Company details and application settings, in one row. |

### Approvals, files and notifications

| Table | Purpose |
| --- | --- |
| `approval_requests` | Requests in the approval centre. |
| `workflow_outbox` | Follow-up events waiting to be processed. |
| `notifications` | Messages shown to users in the app. |
| `file_attachments` | Files attached to records. |
| `stored_files` | Details of uploaded files, and old copies not yet moved to disk. |

### Daily operations and AI

| Table | Purpose |
| --- | --- |
| `daily_ops_settings` | Settings of the daily operations report. |
| `daily_ops_recipients` | People who receive the daily report. |
| `daily_ops_reports` | Generated daily reports. |
| `daily_ops_delivery_logs` | Delivery result of each report. |
| `scheduler_locks` | Locks that stop a scheduled job from running twice. |
| `monthly_delivery_snapshots` | Saved monthly delivery figures of a client. |
| `ai_settings` | Settings of the AI assistant. |
| `ai_conversations` | Conversations with the assistant. |
| `ai_messages` | Messages in a conversation. |
| `ai_action_batches` | Groups of actions proposed by the assistant. |
| `ai_action_batch_items` | Single actions in a group. |
| `ai_executions` | Record of executed action groups. |
| `ai_employee_profiles` | Work profiles used to suggest assignees. |
| `ai_memory` | Facts the assistant keeps for later use. |
| `ai_workflow_rules` | Workflow rules for the assistant. |

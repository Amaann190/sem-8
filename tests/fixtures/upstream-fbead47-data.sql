-- A few rows written the way the ORIGINAL upstream code (fbead47) stored them, for tests/integration/migrations-converge.test.ts.
-- Money is float4 (real), timestamps are naive (UTC wall clock), booleans and dates are text. Deliberately includes the
-- awkward cases the converge step has to handle:
--   * float4 amounts that only round-trip through their decimal text (1234567.9, 33333.34)
--   * two invoices with the same number in the same financial year, one without a number date
--   * legacy overtime (no approval column existed), a user with a salary only in employees.salary
--   * content_posts / task_events pointing at rows that no longer exist (dangling ids), a duplicate event key
--   * a hidden-item preference of a user that no longer exists, a proposal without a share token, a portal link
INSERT INTO users (id, name, email, password_hash, role, system_role, monthly_salary, hourly_cost_rate, created_at, updated_at) VALUES
  ('u-root', 'Root Admin', 'root@agency.test', 'x', 'SUPER_ADMIN', 'SUPER_ADMIN', 0, 500, '2026-01-05 10:00:00', '2026-01-05 10:00:00'),
  ('u-emp1', 'Asha Employee', 'asha@agency.test', 'x', 'EMPLOYEE', 'EMPLOYEE', 45000.5, 500, '2026-01-06 09:30:00', '2026-01-06 09:30:00'),
  ('u-emp2', 'Ravi Employee', 'ravi@agency.test', 'x', 'EMPLOYEE', 'EMPLOYEE', 0, 500, '2026-01-07 09:30:00', '2026-01-07 09:30:00');
--> statement-breakpoint
INSERT INTO employees (id, user_id, designation, salary, manager_id) VALUES
  ('e-1', 'u-emp1', 'Editor', 0, 'u-root'),
  ('e-2', 'u-emp2', 'Designer', 30000, 'u-root');
--> statement-breakpoint
INSERT INTO clients (id, company_name, monthly_retainer, portal_token, created_at, updated_at) VALUES
  ('c-1', 'Acme Pvt Ltd', 25000.5, 'portal-token-acme', '2026-02-01 08:00:00', '2026-02-01 08:00:00'),
  ('c-2', 'Globex', 0, NULL, '2026-02-02 08:00:00', '2026-02-02 08:00:00');
--> statement-breakpoint
INSERT INTO leads (id, title, value, created_at, updated_at) VALUES ('l-1', 'Big deal', 1234567.9, '2026-03-01 00:00:00', '2026-03-01 00:00:00');
--> statement-breakpoint
INSERT INTO projects (id, name, client_id, assigned_to) VALUES ('p-1', 'Launch', 'c-1', 'u-emp1');
--> statement-breakpoint
INSERT INTO tasks (id, title, project_id, assignee_id) VALUES ('t-1', 'Edit reel', 'p-1', 'u-emp1');
--> statement-breakpoint
INSERT INTO invoices (id, number, client_id, status, invoice_date, subtotal, tax_amount, total, discount, created_at, updated_at) VALUES
  ('i-1', '0001', 'c-1', 'PAID',  '2026-05-10', 1046362.5, 188345.25, 1234567.9, 0, '2026-05-10 11:00:00', '2026-05-12 11:00:00'),
  ('i-2', '0001', 'c-2', 'SENT',  '2026-06-01', 100, 18, 118, 10, '2026-06-01 11:00:00', '2026-06-01 11:00:00'),
  ('i-3', '0002', 'c-1', 'DRAFT', NULL, 33333.34, 0, 33333.34, 0, '2026-02-20 07:00:00', '2026-02-20 07:00:00');
--> statement-breakpoint
INSERT INTO invoice_items (id, invoice_id, description, qty, unit_price, tax_percent) VALUES
  ('ii-1', 'i-1', 'Retainer', 1, 1046362.5, 18),
  ('ii-2', 'i-2', 'Reel', 2, 50, 18);
--> statement-breakpoint
INSERT INTO payments (id, invoice_id, amount, tds_amount, payment_date) VALUES ('pay-1', 'i-1', 1234567.9, 0, '2026-05-20 10:00:00');
--> statement-breakpoint
INSERT INTO quotations (id, number, client_id, quotation_date, subtotal, total) VALUES ('q-1', 'Q-1', 'c-1', '2026-04-02', 500.5, 590.59);
--> statement-breakpoint
INSERT INTO purchase_orders (id, number, client_id, order_date, subtotal, total) VALUES ('po-1', 'PO-1', 'c-1', '2025-12-31', 200, 236);
--> statement-breakpoint
INSERT INTO attendance (id, user_id, date, check_in_at, check_out_at, overtime_min, overtime_check_in_at, overtime_check_out_at) VALUES
  ('a-1', 'u-emp1', '2026-07-01', '2026-07-01 04:00:00', '2026-07-01 12:30:00', 90, '2026-07-01 13:00:00', '2026-07-01 14:30:00'),
  ('a-2', 'u-emp1', '2026-07-02', '2026-07-02 04:00:00', '2026-07-02 12:30:00', 0, NULL, NULL);
--> statement-breakpoint
INSERT INTO holidays (id, name, date, type, is_paid) VALUES ('h-1', 'Republic Day', '2026-01-26', 'NATIONAL', true), ('h-2', 'Holi', '2026-03-04', 'FESTIVAL', true);
--> statement-breakpoint
INSERT INTO leave_requests (id, user_id, type, start_date, end_date, status) VALUES ('lr-1', 'u-emp1', 'CASUAL', '2026-08-03', '2026-08-04', 'APPROVED');
--> statement-breakpoint
INSERT INTO leave_balances (id, user_id, year) VALUES ('lb-1', 'u-emp1', 2026);
--> statement-breakpoint
INSERT INTO content_posts (id, client_id, title, assignee_id, linked_task_id, editor_id, videographer_id, idea_id, created_at) VALUES
  ('cp-ok',     'c-1', 'Valid links',     'u-emp1', 't-1',        'u-emp1',  'u-emp2',  NULL, '2026-09-01 10:00:00'),
  ('cp-orphan', 'c-1', 'Dangling links',  NULL,     'task-gone',  'user-gone', NULL,      'idea-gone', '2026-09-02 10:00:00');
--> statement-breakpoint
INSERT INTO task_events (id, task_id, event_type, idempotency_key, occurred_at) VALUES
  ('te-1', 't-1', 'CREATED', 'key-1', '2026-09-01 10:00:00'),
  ('te-2', 't-1', 'ASSIGNED', 'key-1', '2026-09-01 10:05:00'),
  ('te-3', 't-1', 'COMPLETED', NULL, '2026-09-01 10:10:00');
--> statement-breakpoint
INSERT INTO user_hidden_items (id, user_id, entity_type, entity_id) VALUES ('uh-1', 'u-emp1', 'TASK', 't-1'), ('uh-2', 'u-gone', 'TASK', 't-1');
--> statement-breakpoint
INSERT INTO proposals (id, title, client_id, share_token) VALUES ('pr-1', 'Proposal without a token', 'c-1', NULL);
--> statement-breakpoint
INSERT INTO agency_settings (id, agency_name, gst_registration_state) VALUES ('default', 'Blink Beyond', 'Maharashtra');

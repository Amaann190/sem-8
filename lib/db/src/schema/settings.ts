import { pgTable, text, timestamp, integer, bigint } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { rate } from "./_money";

export const agencySettingsTable = pgTable("agency_settings", {
  id: text("id").primaryKey().default("default"),
  agencyName: text("agency_name").notNull().default("AGENCY OS"),
  email: text("email"),
  phone: text("phone"),
  address: text("address"),
  website: text("website"),
  primaryColor: text("primary_color").notNull().default("#6366f1"),
  currency: text("currency").notNull().default("INR"),
  taxLabel: text("tax_label").notNull().default("GST"),
  taxPercent: rate("tax_percent").notNull().default(18),
  gstRegistered: integer("gst_registered").notNull().default(1),
  gstin: text("gstin"),
  gstRegistrationState: text("gst_registration_state").notNull().default("Maharashtra"),
  businessPan: text("business_pan"),
  financialYearStartMonth: integer("financial_year_start_month").notNull().default(4),
  logoUrl: text("logo_url"),
  workDayStart: text("work_day_start").notNull().default("09:00"),
  workDayEnd: text("work_day_end").notNull().default("18:00"),
  workingDays: text("working_days").notNull().default("1,2,3,4,5"),
  gracePeriodMin: integer("grace_period_min").notNull().default(30),
  halfDayCutoffTime: text("half_day_cutoff_time").notNull().default("12:00"),
  absentCutoffTime: text("absent_cutoff_time").notNull().default("11:00"),
  // Company / issuer details printed on invoices, quotations and POs (GET/PUT /api/settings/company).
  // Nothing here has a fake default: empty means "not set".
  legalName: text("legal_name"),
  companyCity: text("company_city"),
  companyState: text("company_state"),
  companyStateCode: text("company_state_code"),
  companyPincode: text("company_pincode"),
  bankName: text("bank_name"),
  bankAccountName: text("bank_account_name"),
  bankAccountNumber: text("bank_account_number"),
  bankIfsc: text("bank_ifsc"),
  upiId: text("upi_id"),
  // Next Telegram getUpdates offset, so a restart does not replay (or lose) bot updates. Written by the poller only.
  telegramUpdateOffset: bigint("telegram_update_offset", { mode: "number" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const insertAgencySettingsSchema = createInsertSchema(agencySettingsTable);
export type InsertAgencySettings = z.infer<typeof insertAgencySettingsSchema>;
export type AgencySettings = typeof agencySettingsTable.$inferSelect;

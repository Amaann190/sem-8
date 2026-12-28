import type { Context } from "./context";
import { addDays, istInstant, makeGstin, makePan } from "./values";

export async function seedCompany(ctx: Context): Promise<void> {
  const root = ctx.as("root");
  const pan = makePan("C", 1);
  await root.patch("/settings", { agencyName: "Agency OS" });
  await root.put("/settings/company", {
    legalName: "Agency OS Demo Studio Private Limited", address: "1 Make-Believe Road, Imaginary Nagar", city: "Mumbai",
    state: "Maharashtra", stateCode: "27", pincode: "400001", gstin: makeGstin("27", pan), pan,
    email: "accounts@agencyos.test", website: "https://agencyos.test",
    bankName: "Demo Bank", bankAccountName: "Agency OS Demo Studio Private Limited", bankAccountNumber: "000000001234",
    ifsc: "DEMO0000001", upiId: "agencyos@demo",
  });
}

const item = (description: string, qty: number, unitPrice: number, taxPercent = 18) => ({ description, hsnSac: "998361", qty, unitPrice, taxPercent });

export async function seedQuotations(ctx: Context): Promise<void> {
  const finance = ctx.as("finance");
  const quotes: Array<[number, string, number, number, ReturnType<typeof item>[], number]> = [
    // client, status, days ago, valid for, lines, discount
    [0, "DRAFT", 1, 15, [item("Festive photo shoot (one day)", 1, 32000), item("Edited reels", 4, 6500)], 0],
    [4, "SENT", 4, 20, [item("Hotel photo day", 2, 38000), item("Drone footage", 1, 15000)], 5000],
    [3, "SENT", 9, 15, [item("Influencer coordination", 1, 40000)], 0],
    [2, "DECLINED", 33, 15, [item("Menu redesign", 1, 24000)], 0],
    [1, "EXPIRED", 40, 10, [item("Packaging mock-ups", 3, 9000)], 0],
    [6, "ACCEPTED", 12, 30, [item("Website content writing", 10, 1800), item("Stock images", 1, 7500)], 1500],
  ];
  const make = async ([client, status, ago, validDays, lineItems, discount]: (typeof quotes)[number]) => {
    const quotationDate = addDays(ctx.today, -ago);
    const quote = await finance.post("/quotations", {
      clientId: ctx.clients[client].id, status: "DRAFT", quotationDate, validUntil: addDays(quotationDate, validDays), lineItems,
      discount, discountType: "FIXED", notes: "Prices exclude third-party costs.", termsAndConditions: "50% advance to start the work.",
    });
    if (status !== "DRAFT") await finance.patch(`/quotations/${quote.id}`, { status: "SENT" });
    if (status !== "DRAFT" && status !== "SENT") await finance.patch(`/quotations/${quote.id}`, { status });
    // Direct write: the API stamps the creation time itself.
    await ctx.pool.query("UPDATE quotations SET created_at = $2 WHERE id = $1", [quote.id, istInstant(quotationDate, "12:00")]);
    return quote;
  };
  for (const quote of quotes) await make(quote);

  // One accepted quotation becomes a tax invoice and one becomes a proforma, through the real conversions.
  const toInvoice = await make([0, "ACCEPTED", 14, 30, [item("Recipe video series", 3, 12000)], 0]);
  const invoice = await finance.post(`/quotations/${toInvoice.id}/convert-to-invoice`);
  const toProforma = await make([4, "ACCEPTED", 7, 30, [item("Room tour film", 1, 55000)], 0]);
  const proforma = await finance.post(`/quotations/${toProforma.id}/convert-to-proforma-invoice`);
  // The conversion leaves the due date empty.
  for (const made of [invoice, proforma]) {
    await finance.patch(`/invoices/${(made.invoice ?? made).id}`, { dueDate: addDays(ctx.today, 15) });
  }
}

interface InvoiceSpec {
  client: number;
  ago: number;
  /** Days until the invoice is due, counted from its date. */
  terms: number;
  lines: ReturnType<typeof item>[];
  discount?: number;
  proforma?: boolean;
  status: "DRAFT" | "SENT" | "VIEWED" | "OVERDUE" | "CANCELLED";
  /** Days ago, share of the total (before TDS), TDS percent of the taxable value. */
  payments?: Array<{ ago: number; share: number; tds?: number; method: string }>;
}

export async function seedInvoices(ctx: Context): Promise<void> {
  const finance = ctx.as("finance");
  // Oldest first, so invoice numbers follow the dates.
  const invoices: InvoiceSpec[] = [
    { client: 0, ago: 58, terms: 15, lines: [item("Monthly social media retainer", 1, 45000)], status: "SENT", payments: [{ ago: 47, share: 1, method: "UPI" }] },
    { client: 4, ago: 56, terms: 15, lines: [item("Monthly social media retainer", 1, 90000), item("Extra reels", 2, 7500)], status: "SENT", payments: [{ ago: 40, share: 1, tds: 10, method: "BANK_TRANSFER" }] },
    { client: 3, ago: 50, terms: 15, lines: [item("Performance marketing retainer", 1, 75000)], status: "SENT", payments: [{ ago: 36, share: 0.5, method: "BANK_TRANSFER" }, { ago: 24, share: 0.5, method: "BANK_TRANSFER" }] },
    { client: 5, ago: 46, terms: 10, lines: [item("Brand identity, first half", 1, 80000)], discount: 5000, status: "SENT", payments: [{ ago: 35, share: 1, method: "CHEQUE" }] },
    { client: 2, ago: 42, terms: 15, lines: [item("Monthly social media retainer", 1, 30000)], status: "OVERDUE" },
    { client: 1, ago: 40, terms: 30, lines: [item("Launch campaign, advance", 1, 60000)], status: "OVERDUE", payments: [{ ago: 16, share: 0.4, method: "UPI" }] },
    { client: 6, ago: 34, terms: 15, lines: [item("Website design stage", 1, 70000)], status: "CANCELLED" },
    { client: 6, ago: 33, terms: 45, lines: [item("Website design stage", 1, 65000)], status: "SENT", payments: [{ ago: 11, share: 0.5, method: "BANK_TRANSFER" }] },
    { client: 0, ago: 28, terms: 15, lines: [item("Monthly social media retainer", 1, 45000)], status: "SENT", payments: [{ ago: 15, share: 1, method: "UPI" }] },
    { client: 5, ago: 12, terms: 30, lines: [item("Brand identity, second half", 1, 80000)], status: "VIEWED" },
    { client: 4, ago: 8, terms: 30, lines: [item("Hotel lobby shoot, advance", 1, 25000)], proforma: true, status: "SENT" },
    { client: 3, ago: 6, terms: 21, lines: [item("Extra ad variations", 6, 4500), item("Landing page copy", 1, 12000)], discount: 2000, status: "SENT" },
    { client: 2, ago: 1, terms: 15, lines: [item("Weekend stories package", 1, 18000)], status: "DRAFT" },
  ];
  for (const spec of invoices) {
    const invoiceDate = addDays(ctx.today, -spec.ago);
    const invoice = await finance.post("/invoices", {
      clientId: ctx.clients[spec.client].id, invoiceType: spec.proforma ? "PROFORMA" : "TAX_INVOICE", invoiceDate,
      dueDate: addDays(invoiceDate, spec.terms), placeOfSupply: ctx.clients[spec.client].state, lineItems: spec.lines,
      discount: spec.discount ?? 0, discountType: "FIXED", status: "DRAFT", notes: "Thank you for your business.",
    });
    if (spec.status !== "DRAFT") await finance.patch(`/invoices/${invoice.id}`, { status: spec.status === "CANCELLED" ? "SENT" : spec.status });
    if (spec.status === "CANCELLED") await finance.post(`/invoices/${invoice.id}/cancel`, { reason: "Wrong amount; a corrected invoice was issued." });

    let remaining = Math.round(Number(invoice.total) * 100);
    const payments = spec.payments ?? [];
    const settles = payments.reduce((sum, p) => sum + p.share, 0) >= 1;
    for (const [i, p] of payments.entries()) {
      // Whole paise; the last payment of a settled invoice takes whatever is left.
      const gross = settles && i === payments.length - 1 ? remaining : Math.round(Number(invoice.total) * p.share) * 100;
      const taxable = Math.round((Number(invoice.subtotal) - Number(invoice.discountAmount ?? 0)) * 100);
      const tds = p.tds ? Math.round((taxable * p.tds) / 100) : 0;
      remaining -= gross;
      const paymentDate = istInstant(addDays(ctx.today, -p.ago), "13:00");
      const { payment } = await finance.post(`/invoices/${invoice.id}/payments`, {
        amount: (gross - tds) / 100, tdsAmount: tds / 100, paymentMethod: p.method, referenceNumber: `DEMO-${spec.ago}-${i + 1}`,
        paymentDate: paymentDate.toISOString(), notes: tds ? "Client deducted TDS at 10% of the taxable value." : undefined,
      });
      // Direct write: the row's own creation time is always "now".
      await ctx.pool.query("UPDATE payments SET created_at = $2 WHERE id = $1", [payment.id, paymentDate]);
    }
    await ctx.pool.query("UPDATE invoices SET created_at = $2 WHERE id = $1", [invoice.id, istInstant(invoiceDate, "11:30")]);
  }
  // Draft retainer invoices for this month, made by the app's own billing run. It also charges the approved client
  // expenses that are not on an invoice yet, so the expenses are filed before this.
  await finance.post("/invoices/generate-retainers", { month: ctx.today.slice(0, 7) });
  // Overdue invoices lower a client's health.
  for (const client of ctx.clients) await ctx.as("root").post(`/clients/${client.id}/recalculate-health`);
}

export async function seedPurchasesAndExpenses(ctx: Context): Promise<void> {
  const finance = ctx.as("finance");
  const vendors: Array<[string, string, string, string, string, string, string, string]> = [
    ["lights", "Glowworm Studio Rentals", "Bela Lampwick", "Mumbai", "Maharashtra", "27", "Equipment rental", "VENDOR"],
    ["print", "Inky Elephant Printers", "Chetan Pressman", "Pune", "Maharashtra", "27", "Printing", "VENDOR"],
    ["software", "Cloud Hammock Software", "Divya Hammocks", "Bengaluru", "Karnataka", "29", "Software", "VENDOR"],
    ["animator", "Eshan Flipbook", "Eshan Flipbook", "Mumbai", "Maharashtra", "27", "Animation", "FREELANCER"],
  ];
  for (const [i, [key, name, contactPerson, city, state, code, category, vendorType]] of vendors.entries()) {
    const pan = makePan(vendorType === "FREELANCER" ? "P" : "C", 40 + i);
    const gstin = makeGstin(code, pan);
    const vendor = await finance.post("/vendors", {
      name, contactPerson, email: `billing@vendor-${i + 1}.example.com`, city, state, postalCode: "400001",
      address: `${5 + i} Workshop Street, ${city}`, gstin, pan, category, vendorType,
    });
    ctx.vendors.set(key, { id: vendor.id, gstin });
  }

  const orders: Array<[string, number, string, number, number, ReturnType<typeof item>[]]> = [
    // vendor, client, status, ordered days ago, delivery days after, lines
    ["lights", 0, "RECEIVED", 24, 5, [item("LED light kit, day rent", 2, 3500), item("Backdrop stand", 1, 1200)]],
    ["print", 0, "ORDERED", 6, 12, [item("In-store poster, A2", 60, 95, 12)]],
    ["software", 3, "APPROVED", 10, 15, [item("Report tool licence", 3, 2400)]],
    ["animator", 1, "SENT", 3, 14, [item("Title animation", 1, 14000)]],
    ["print", 5, "DRAFT", 1, 20, [item("Guidelines booklet", 25, 320, 12)]],
    ["lights", 4, "CANCELLED", 18, 6, [item("Camera slider, day rent", 1, 2800)]],
  ];
  for (const [vendorKey, client, status, ago, delivery, lineItems] of orders) {
    const orderDate = addDays(ctx.today, -ago);
    const order = await finance.post("/purchase-orders", {
      vendorId: ctx.vendors.get(vendorKey)!.id, clientId: ctx.clients[client].id, status: "DRAFT", orderDate,
      deliveryDate: addDays(orderDate, delivery), lineItems, notes: "Please mention the order number on the bill.",
    });
    if (status !== "DRAFT") {
      const flow = ["SENT", "APPROVED", "ORDERED"];
      const end = status === "RECEIVED" ? "ORDERED" : status;
      const steps = end === "CANCELLED" ? ["SENT", "CANCELLED"] : flow.slice(0, flow.indexOf(end) + 1);
      for (const step of steps) await finance.patch(`/purchase-orders/${order.id}`, { status: step });
    }
    if (status === "RECEIVED") {
      await finance.patch(`/purchase-orders/${order.id}/receipt`, {
        receiptNumber: "GSR-0042", receiptDate: addDays(orderDate, delivery), itcEligible: true, paymentMode: "BANK_TRANSFER",
      });
    }
    // Direct write: creation time is always "now" in the API.
    await ctx.pool.query("UPDATE purchase_orders SET created_at = $2 WHERE id = $1", [order.id, istInstant(orderDate, "14:00")]);
  }

  const expenses: Array<[string, string, string, number, number, string, number | null, string]> = [
    // who, category, description, amount, days ago, final status, client, vendor name
    ["videographer", "SHOOT_LOGISTICS", "Taxi with camera gear", 1480, 18, "REIMBURSED", 0, "City Taxi Demo"],
    ["coordinator", "FOOD_MEALS", "Crew lunch on shoot day", 2360, 18, "REIMBURSED", 0, "Lunchbox Demo"],
    ["am", "CLIENT_ENTERTAINMENT", "Coffee with the client team", 1120, 13, "APPROVED", 5, "Cafe Demo"],
    ["productionCoordinator", "EQUIPMENT_RENTAL", "Extra battery pack for the lobby shoot", 1950, 6, "APPROVED", 4, "Battery Hire Demo"],
    ["designer", "SOFTWARE_LICENSES", "Font licence", 3540, 21, "APPROVED", null, "Font Shop Demo"],
    ["editor", "EQUIPMENT_RENTAL", "Spare drive rental", 1770, 9, "SUBMITTED", null, "Drive Rental Demo"],
    ["sales", "TRAVEL", "Train to a prospect meeting", 860, 7, "SUBMITTED", null, "Rail Demo"],
    ["developer", "OFFICE_SUPPLIES", "Desk lamp for home", 2499, 15, "REJECTED", null, "Lamp Shop Demo"],
    ["strategist", "OTHER", "Research books", 1250, 3, "SUBMITTED", null, "Book Shop Demo"],
  ];
  for (const [who, category, description, amount, ago, status, client, vendorName] of expenses) {
    // Ordinary employees cannot file expenses themselves (no expenses module), so Finance files for them.
    const expense = await finance.post("/expenses", {
      userId: ctx.id(who), category, description, amount, taxPercent: 5, spendDate: addDays(ctx.today, -ago), vendorName,
      ...(client === null ? {} : { clientId: ctx.clients[client].id }), receiptReference: `BILL-${100 + ago}`,
    });
    if (status === "APPROVED" || status === "REIMBURSED") await finance.patch(`/expenses/${expense.id}/approve`, {});
    if (status === "REIMBURSED") await finance.patch(`/expenses/${expense.id}/reimburse`, {});
    if (status === "REJECTED") await finance.patch(`/expenses/${expense.id}/reject`, { rejectionReason: "Home furniture is not covered by the policy." });
    // Direct write: creation time is always "now" in the API.
    await ctx.pool.query("UPDATE employee_expenses SET created_at = $2 WHERE id = $1", [expense.id, istInstant(addDays(ctx.today, -ago), "18:30")]);
  }
}

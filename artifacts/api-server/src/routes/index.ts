import { Router, type IRouter } from "express";
import crypto from "crypto";
import authRouter from "./auth";
import clientErrorsRouter from "./clientErrors";
import clientsRouter from "./clients";
import leadsRouter from "./leads";
import projectsRouter from "./projects";
import tasksRouter from "./tasks";
import contentRouter from "./content";
import invoicesRouter from "./invoices";
import quotationsRouter from "./quotations";
import proposalsRouter from "./proposals";
import usersRouter from "./users";
import dashboardRouter from "./dashboard";
import attendanceRouter from "./attendance";
import leavesRouter from "./leaves";
import settingsRouter from "./settings";
import purchaseOrdersRouter from "./purchase-orders";
import socialAccountsRouter from "./social-accounts";
import uploadsRouter from "./uploads";
import activityLogsRouter from "./activityLogs";
import leadContactsRouter from "./leadContacts";
import timeRouter from "./time";
import feedbackRouter from "./feedback";
import attachmentsRouter from "./attachments";
import aiRouter from "./ai";
import meetingsRouter from "./meetings";
import notificationsRouter from "./notifications";
import employeesRouter from "./employees";
import workReportsRouter from "./workReports";
import performanceRouter from "./performance";
import rolesRouter from "./roles";
import expensesRouter from "./expenses";
import gstRouter from "./gst";
import vendorsRouter from "./vendors";
import holidaysRouter from "./holidays";
import shootsRouter from "./shoots";
import payrollRouter from "./payroll";
import approvalsRouter from "./approvals";
import ideationRouter from "./ideation";
import deliveryTruthRouter from "./deliveryTruth";
import workloadRouter from "./workload";
import dailyOpsRouter from "./dailyOps";
import aiOpsRouter from "../modules/ai/aiOpsRoutes";
import { requireAuth } from "../middleware/auth";
import { runScheduledDailyOpsTick } from "../services/dailyOpsScheduler";

const router: IRouter = Router();

router.use(authRouter);
// Public: the login page and the shared client pages can crash too.
router.use(clientErrorsRouter);

// Scheduled daily 7:00 PM IST cron trigger (for serverless / external schedulers)
function cronAuthorized(req: any, secret: string): boolean {
  const provided = Buffer.from(String(req.headers.authorization || ""));
  const expected = Buffer.from(`Bearer ${secret}`);
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}

// GET (Vercel cron) and POST only; never `all` so odd verbs cannot trigger it.
router.route("/daily-ops/cron").get(cronHandler).post(cronHandler);

async function cronHandler(req: any, res: any, next: any) {
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret) {
      return res.status(503).json({ error: "CRON_SECRET is not configured on server" });
    }
    if (!cronAuthorized(req, secret)) {
      return res.status(401).json({ error: "Unauthorized cron trigger" });
    }
    const force = req.query.force === "true";
    const result = await runScheduledDailyOpsTick({ force });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
}

router.use(requireAuth);

router.use("/clients", clientsRouter);
router.use("/leads", leadsRouter);
router.use("/leads", leadContactsRouter);
router.use("/projects", projectsRouter);
router.use("/tasks", tasksRouter);
router.use("/content-posts", contentRouter);
router.use("/content", contentRouter);
router.use("/invoices", invoicesRouter);
router.use("/quotations", quotationsRouter);
router.use("/proposals", proposalsRouter);
router.use("/users", usersRouter);
router.use("/roles", rolesRouter);
router.use("/dashboard", dashboardRouter);
router.use(attendanceRouter);
router.use(leavesRouter);
router.use(settingsRouter);
router.use("/purchase-orders", purchaseOrdersRouter);
router.use("/social-accounts", socialAccountsRouter);
router.use("/uploads", uploadsRouter);
router.use(activityLogsRouter);
router.use("/time", timeRouter);
router.use("/client", feedbackRouter);
router.use("/attachments", attachmentsRouter);
router.use("/ai", aiRouter);
router.use("/meetings", meetingsRouter);
router.use("/notifications", notificationsRouter);
router.use("/employees", employeesRouter);
router.use("/work-reports", workReportsRouter);
router.use("/performance", performanceRouter);
router.use("/expenses", expensesRouter);
router.use("/gst", gstRouter);
router.use("/vendors", vendorsRouter);
router.use("/holidays", holidaysRouter);
router.use("/shoots", shootsRouter);
router.use("/payroll", payrollRouter);
router.use("/approvals", approvalsRouter);
router.use("/ideation", ideationRouter);
router.use("/delivery-truth", deliveryTruthRouter);
router.use("/workload", workloadRouter);
router.use("/daily-ops", dailyOpsRouter);
router.use("/ai-ops", aiOpsRouter);

export default router;

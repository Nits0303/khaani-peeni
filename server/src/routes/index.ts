import { Router } from "express";
import { isDatabaseReady } from "../db";
import { sendError } from "../lib/api-response";
import { authMiddleware } from "../middleware/auth";
import { branchContextMiddleware } from "../middleware/branch-context";
import { deviceContextMiddleware } from "../middleware/device-context";
import { analyticsRouter } from "./analytics";
import { authProtectedRouter, authPublicRouter } from "./auth";
import { branchesRouter } from "./branches";
import { customersRouter } from "./customers";
import { dashboardRouter } from "./dashboard";
import { couponsRouter } from "./coupons";
import { discountsRouter } from "./discounts";
import { infrastructureRouter } from "./infrastructure";
import { banquetsRouter } from "./banquets";
import { kitchenConfigRouter } from "./kitchen-config";
import { kitchensRouter } from "./kitchens";
import { kotRouter } from "./kot";
import { menuRouter } from "./menu";
import { noticesRouter } from "./notices";
import { profileRouter } from "./profile";
import { ordersRouter } from "./orders";
import { promosRouter } from "./promos";
import { receiptsRouter } from "./receipts";
import { reservationsRouter } from "./reservations";
import { auditLogsRouter } from "./audit-logs";
import { rolesRouter } from "./roles";
import { settingsRouter } from "./settings";
import { setupRouter } from "./setup";
import { staffRouter } from "./staff";
import { stationGroupsRouter } from "./station-groups";
import { stockRouter } from "./stock";
import { stockSuppliersRouter } from "./stock-suppliers";
import { stockPurchaseOrdersRouter } from "./stock-purchase-orders";
import { tablesRouter } from "./tables";
import { syncRouter } from "./sync";
import { attendanceRouter } from "./attendance";
import { leaveRequestsRouter } from "./leave-requests";
import { loyaltyRouter } from "./loyalty-deals";
import { warningsRouter } from "./warnings";
import { systemRouter } from "./system";

export const apiRouter = Router();

apiRouter.use((_req, res, next) => {
  if (!isDatabaseReady()) {
    sendError(
      res,
      503,
      "DATABASE_UNAVAILABLE",
      "The local database could not start (native SQLite module missing or wrong for Electron). Quit this app completely (and stop npm run dev), then in the project folder run: npm run rebuild:native — if you see EPERM, the app was still running and locking the file. Then run npm run dev again."
    );
    return;
  }
  next();
});

apiRouter.use("/setup", setupRouter);
apiRouter.use("/auth", authPublicRouter);

apiRouter.use(authMiddleware);
apiRouter.use(branchContextMiddleware);
apiRouter.use(deviceContextMiddleware);

apiRouter.use("/auth", authProtectedRouter);
apiRouter.use("/branches", branchesRouter);
apiRouter.use("/profile", profileRouter);
apiRouter.use("/settings", settingsRouter);
apiRouter.use("/tables", tablesRouter);
apiRouter.use("/infrastructure", infrastructureRouter);
apiRouter.use("/banquets", banquetsRouter);
apiRouter.use("/kitchens", kitchensRouter);
apiRouter.use("/kitchen-config", kitchenConfigRouter);
apiRouter.use("/station-groups", stationGroupsRouter);
apiRouter.use("/kot", kotRouter);
apiRouter.use("/menu", menuRouter);
apiRouter.use("/orders", ordersRouter);
apiRouter.use("/receipts", receiptsRouter);
apiRouter.use("/stock/suppliers", stockSuppliersRouter);
apiRouter.use("/stock/purchase-orders", stockPurchaseOrdersRouter);
apiRouter.use("/stock", stockRouter);
apiRouter.use("/reservations", reservationsRouter);
apiRouter.use("/analytics", analyticsRouter);
apiRouter.use("/staff", staffRouter);
apiRouter.use("/roles", rolesRouter);
apiRouter.use("/audit-logs", auditLogsRouter);
apiRouter.use("/customers", customersRouter);
apiRouter.use("/notices", noticesRouter);
apiRouter.use("/discounts", discountsRouter);
apiRouter.use("/coupons", couponsRouter);
apiRouter.use("/dashboard", dashboardRouter);
apiRouter.use("/system", systemRouter);
apiRouter.use("/sync", syncRouter);
apiRouter.use("/attendance", attendanceRouter);
apiRouter.use("/leave-requests", leaveRequestsRouter);
apiRouter.use("/loyalty", loyaltyRouter);
apiRouter.use("/promos", promosRouter);
apiRouter.use("/warnings", warningsRouter);

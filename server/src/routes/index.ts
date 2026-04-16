import { Router } from "express";
import { isDatabaseReady } from "../db";
import { sendError } from "../lib/api-response";
import { authMiddleware } from "../middleware/auth";
import { deviceContextMiddleware } from "../middleware/device-context";
import { analyticsRouter } from "./analytics";
import { authProtectedRouter, authPublicRouter } from "./auth";
import { customersRouter } from "./customers";
import { dashboardRouter } from "./dashboard";
import { couponsRouter } from "./coupons";
import { discountsRouter } from "./discounts";
import { menuRouter } from "./menu";
import { noticesRouter } from "./notices";
import { profileRouter } from "./profile";
import { ordersRouter } from "./orders";
import { receiptsRouter } from "./receipts";
import { auditLogsRouter } from "./audit-logs";
import { rolesRouter } from "./roles";
import { settingsRouter } from "./settings";
import { setupRouter } from "./setup";
import { staffRouter } from "./staff";
import { stockRouter } from "./stock";
import { tablesRouter } from "./tables";
import { syncRouter } from "./sync";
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
apiRouter.use(deviceContextMiddleware);

apiRouter.use("/auth", authProtectedRouter);
apiRouter.use("/profile", profileRouter);
apiRouter.use("/settings", settingsRouter);
apiRouter.use("/tables", tablesRouter);
apiRouter.use("/menu", menuRouter);
apiRouter.use("/orders", ordersRouter);
apiRouter.use("/receipts", receiptsRouter);
apiRouter.use("/stock", stockRouter);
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

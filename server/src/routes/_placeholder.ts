import { Router } from "express";
import { sendSuccess } from "../lib/api-response";

export const createPlaceholderRouter = (moduleName: string): Router => {
  const router = Router();
  router.get("/", (_req, res) => {
    sendSuccess(res, {
      module: moduleName,
      message: `${moduleName} module coming soon.`,
    });
  });
  return router;
};

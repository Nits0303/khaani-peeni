import { randomUUID } from "node:crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { getDb, getSqlite } from "../db";
import { branches, outletConfig, roles, users } from "../db/schema";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";

export const setupRouter = Router();

const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z]\dZ[A-Z0-9]$/;

setupRouter.get("/status", (_req, res) => {
  try {
    const db = getDb();
    const row = db.select().from(outletConfig).limit(1).get();
    const setupComplete = Boolean(row?.setupComplete === 1);

    let activeStaff: { id: number; name: string; roleName: string }[] | undefined;
    if (setupComplete) {
      activeStaff = db
        .select({
          id: users.id,
          name: users.name,
          roleName: roles.name,
        })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(eq(users.isActive, 1))
        .all();
    }

    sendSuccess(res, { setupComplete, activeStaff: activeStaff ?? [] });
  } catch {
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

interface CompleteBody {
  step0?: {
    branchName?: string;
    branchCode?: string;
  };
  step1?: {
    shopName?: string;
    outletType?: string;
    outletTypes?: string[];
    currencyCode?: string;
    currencySymbol?: string;
    timezone?: string;
  };
  step2?: {
    fullName?: string;
    username?: string;
    password?: string;
  };
  step3?: {
    gstin?: string;
    fssaiNumber?: string;
    gstRatePercent?: number;
    taxMode?: string;
    taxCalcMode?: string;
  };
}

setupRouter.post("/complete", (req, res) => {
  void (async () => {
  try {
    const db = getDb();
    const existingDone = db.select().from(outletConfig).where(eq(outletConfig.setupComplete, 1)).get();
    if (existingDone) {
      sendError(res, 400, "SETUP_ALREADY_COMPLETE", "Setup has already been completed.");
      return;
    }

    const body = req.body as CompleteBody;
    const s1 = body.step1;
    const s0 = body.step0;
    const s2 = body.step2;
    const branchName = typeof s0?.branchName === "string" ? s0.branchName.trim() : "";
    const branchCode = typeof s0?.branchCode === "string" ? s0.branchCode.trim().toUpperCase() : "";
    if (!branchName || !/^[A-Z0-9]{2,6}$/.test(branchCode)) {
      sendError(res, 400, "VALIDATION_ERROR", "Branch details are incomplete.");
      return;
    }

    const s3 = body.step3 ?? {};

    const requestedOutletTypes =
      Array.isArray(s1?.outletTypes) && s1.outletTypes.length > 0
        ? s1.outletTypes
        : s1?.outletType
          ? [s1.outletType]
          : [];

    if (!s1?.shopName?.trim() || requestedOutletTypes.length === 0 || !s1.currencyCode || !s1.currencySymbol || !s1.timezone) {
      sendError(res, 400, "VALIDATION_ERROR", "Shop details are incomplete.");
      return;
    }

    const allowedTypes = ["DINE_IN", "QSR", "CLOUD_KITCHEN"];
    if (!requestedOutletTypes.every((type) => allowedTypes.includes(type))) {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid outlet type.");
      return;
    }

    if (!s2?.fullName?.trim() || !s2.username?.trim() || !s2.password) {
      sendError(res, 400, "VALIDATION_ERROR", "Admin account details are incomplete.");
      return;
    }

    if (!/^[a-zA-Z0-9_]{4,}$/.test(s2.username)) {
      sendError(res, 400, "VALIDATION_ERROR", "Username must be at least 4 characters and contain only letters, numbers, and underscores.");
      return;
    }

    const pwd = s2.password;
    if (pwd.length < 8 || !/[a-z]/.test(pwd) || !/[A-Z]/.test(pwd) || !/\d/.test(pwd)) {
      sendError(res, 400, "VALIDATION_ERROR", "Password does not meet requirements.");
      return;
    }

    const gstin = s3.gstin?.trim() ?? "";
    if (gstin.length > 0 && !GSTIN_REGEX.test(gstin.toUpperCase())) {
      sendError(res, 400, "VALIDATION_ERROR", "GSTIN format is invalid.");
      return;
    }

    const fssai = s3.fssaiNumber?.trim() ?? "";
    if (fssai.length > 0 && !/^\d{14}$/.test(fssai)) {
      sendError(res, 400, "VALIDATION_ERROR", "FSSAI number must be exactly 14 digits.");
      return;
    }

    let gstRatePercent = s3.gstRatePercent ?? 5;
    if (gstRatePercent < 0 || gstRatePercent > 18) {
      sendError(res, 400, "VALIDATION_ERROR", "GST rate must be between 0 and 18.");
      return;
    }

    const taxMode = s3.taxMode === "INCLUSIVE" ? "INCLUSIVE" : "EXCLUSIVE";
    const taxCalcMode = s3.taxCalcMode === "ON_SUBTOTAL" ? "ON_SUBTOTAL" : "ON_DISCOUNTED";

    const dup = db.select().from(users).where(eq(users.username, s2.username)).get();
    if (dup) {
      sendError(res, 400, "VALIDATION_ERROR", "Username is already taken.");
      return;
    }

    const adminRole = db.select().from(roles).where(eq(roles.name, "Admin")).get();
    if (!adminRole) {
      sendError(res, 500, "SERVER_ERROR", "Admin role is missing. Re-run database seed.");
      return;
    }

    const passwordHash = await bcrypt.hash(s2.password, 12);
    const branchId = randomUUID();
    const gstRatePaise = Math.round(gstRatePercent * 100);

    const shopName = toDisplayName(s1.shopName);
    const businessType = requestedOutletTypes.join(",");
    const currencySymbol = s1.currencySymbol;
    const currencyCode = s1.currencyCode;
    const timezone = s1.timezone;
    const fullName = toDisplayName(s2.fullName);
    const username = s2.username;

    getSqlite().transaction(() => {
      db.insert(branches)
        .values({
          id: branchId,
          name: branchName,
          code: branchCode,
          targetSales: 0,
          isActive: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
        .onConflictDoNothing()
        .run();

      db.insert(outletConfig)
        .values({
          shopName,
          businessType,
          currencySymbol,
          currencyCode,
          timezone,
          gstin: gstin.length ? gstin.toUpperCase() : null,
          fssaiNumber: fssai.length ? fssai : null,
          taxMode,
          taxCalcMode,
          gstRate: gstRatePaise,
          branchId,
          setupComplete: 1,
        })
        .run();

      db.insert(users)
        .values({
          name: fullName,
          username,
          branchId: null,
          isSuperAdmin: 1,
          passwordHash,
          roleId: adminRole.id,
          isActive: 1,
        })
        .run();
    })();

    sendSuccess(res, { ok: true });
  } catch (e) {
    console.error("[setup/complete]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
  })();
});

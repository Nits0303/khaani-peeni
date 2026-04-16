import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { and, eq, ne } from "drizzle-orm";
import { getDb, getUserDataRoot } from "../db";
import { outletConfig, roles, users } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";

const router = Router();

const uploadsDir = (): string => {
  const dir = path.join(getUserDataRoot(), "uploads");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadsDir());
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowed = [".jpg", ".jpeg", ".png", ".webp"];
    const useExt = allowed.includes(ext) ? ext : ".png";
    cb(null, `logo-${Date.now()}${useExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok =
      /^image\/(jpeg|jpg|png|webp)$/i.test(file.mimetype) ||
      /\.(jpe?g|png|webp)$/i.test(file.originalname);
    cb(null, ok);
  },
});

const isValidOptionalPhone = (s: string): boolean => {
  const t = s.trim();
  if (t.length === 0) {
    return true;
  }
  const digits = t.replace(/\D/g, "");
  return digits.length >= 7;
};

const isValidOptionalEmail = (s: string): boolean => {
  const t = s.trim();
  if (t.length === 0) {
    return true;
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t);
};

const resolveLogoPathSafe = (stored: string | null): string | null => {
  if (!stored || stored.trim() === "") {
    return null;
  }
  const uploadsRoot = path.resolve(path.join(getUserDataRoot(), "uploads"));
  const resolved = path.resolve(stored);
  const rel = path.relative(uploadsRoot, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return resolved;
};

router.get("/logo", (req, res) => {
  try {
    const db = getDb();
    const row = db.select({ logoPath: outletConfig.logoPath }).from(outletConfig).limit(1).get();
    const full = resolveLogoPathSafe(row?.logoPath ?? null);
    if (!full) {
      sendError(res, 404, "LOGO_NOT_FOUND", "No logo is configured.");
      return;
    }
    res.sendFile(full, (err) => {
      if (err) {
        console.error("[profile/logo]", err);
      }
    });
  } catch (e) {
    console.error("[profile/logo]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.get("/", (req, res) => {
  try {
    const userId = Number.parseInt(req.auth?.sub ?? "", 10);
    if (!Number.isInteger(userId)) {
      sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
      return;
    }
    const db = getDb();
    const outlet = db.select().from(outletConfig).limit(1).get();
    if (!outlet) {
      sendError(res, 404, "OUTLET_NOT_FOUND", "Outlet configuration is not available.");
      return;
    }
    const userRow = db
      .select({
        name: users.name,
        username: users.username,
        roleName: roles.name,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, userId))
      .get();

    if (!userRow) {
      sendError(res, 404, "USER_NOT_FOUND", "User not found.");
      return;
    }

    sendSuccess(res, {
      outlet: {
        shopName: outlet.shopName,
        address: outlet.address,
        phone: outlet.phone,
        email: outlet.email,
        logoPath: outlet.logoPath,
      },
      user: {
        name: userRow.name,
        username: userRow.username,
        roleName: userRow.roleName,
      },
    });
  } catch (e) {
    console.error("[profile/get]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/me", (req, res) => {
  try {
    const userId = Number.parseInt(req.auth?.sub ?? "", 10);
    if (!Number.isInteger(userId)) {
      sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
      return;
    }

    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const hasName = Object.prototype.hasOwnProperty.call(body, "name");
    const hasUsername = Object.prototype.hasOwnProperty.call(body, "username");
    if (!hasName && !hasUsername) {
      sendError(res, 400, "VALIDATION_ERROR", "Provide name and/or username to update.");
      return;
    }

    const db = getDb();
    const current = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        roleName: roles.name,
        isActive: users.isActive,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, userId))
      .get();

    if (!current || current.isActive !== 1) {
      sendError(res, 401, "SESSION_EXPIRED", "Session expired. Please log in again.");
      return;
    }

    const patch: Partial<{ name: string; username: string; updatedAt: string }> = {};
    const now = new Date().toISOString();

    if (hasName) {
      const name = typeof body.name === "string" ? toDisplayName(body.name) : "";
      if (!name) {
        sendError(res, 400, "VALIDATION_ERROR", "Name cannot be empty.");
        return;
      }
      patch.name = name;
    }

    if (hasUsername) {
      const username = typeof body.username === "string" ? body.username.trim() : "";
      if (username.length < 4 || !/^[a-zA-Z0-9_]+$/.test(username)) {
        sendError(
          res,
          400,
          "VALIDATION_ERROR",
          "Username must be at least 4 characters and use only letters, numbers, and underscores."
        );
        return;
      }
      const taken = db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.username, username), ne(users.id, userId)))
        .get();
      if (taken) {
        sendError(res, 400, "USERNAME_TAKEN", "This username is already in use.");
        return;
      }
      patch.username = username;
    }

    patch.updatedAt = now;
    db
      .update(users)
      .set(patch)
      .where(eq(users.id, userId))
      .run();

    const updated = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        roleName: roles.name,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, userId))
      .get();

    if (!updated) {
      sendError(res, 500, "UPDATE_FAILED", "Could not reload your profile.");
      return;
    }

    insertAuditLog({
      userId,
      action: "USER_PROFILE_UPDATED",
      entityType: "users",
      entityId: userId,
      oldValue: { name: current.name, username: current.username },
      newValue: { name: updated.name, username: updated.username },
    });

    sendSuccess(res, {
      id: updated.id,
      name: updated.name,
      username: updated.username,
      roleName: updated.roleName,
      roleId: updated.roleId,
    });
  } catch (e) {
    console.error("[profile/me]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/restaurant", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  try {
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const shopName = typeof body.shopName === "string" ? body.shopName.trim() : "";
    const address = typeof body.address === "string" ? body.address.trim() : "";
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim() : "";

    if (!shopName) {
      sendError(res, 400, "VALIDATION_ERROR", "Restaurant name is required.");
      return;
    }
    if (!isValidOptionalPhone(phone)) {
      sendError(res, 400, "VALIDATION_ERROR", "Enter a valid phone number (at least 7 digits).");
      return;
    }
    if (!isValidOptionalEmail(email)) {
      sendError(res, 400, "VALIDATION_ERROR", "Enter a valid email address.");
      return;
    }

    const db = getDb();
    const current = db.select().from(outletConfig).limit(1).get();
    if (!current) {
      sendError(res, 404, "OUTLET_NOT_FOUND", "Outlet configuration is not available.");
      return;
    }

    /**
     * Outlet identity fields apply only to future receipts and displays.
     * Existing receipts keep their immutable snapshots from billing time (enforced when billing ships).
     */
    const now = new Date().toISOString();
    db.update(outletConfig)
      .set({
        shopName,
        address: address || null,
        phone: phone || null,
        email: email || null,
        updatedAt: now,
      })
      .where(eq(outletConfig.id, current.id))
      .run();

    const updated = db.select().from(outletConfig).where(eq(outletConfig.id, current.id)).get();
    if (!updated) {
      sendError(res, 500, "UPDATE_FAILED", "Could not reload outlet configuration.");
      return;
    }

    const uid = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(uid) ? uid : null,
      action: "OUTLET_CONFIG_UPDATED",
      entityType: "outlet_config",
      entityId: null,
      oldValue: {
        shopName: current.shopName,
        address: current.address,
        phone: current.phone,
        email: current.email,
      },
      newValue: {
        shopName: updated.shopName,
        address: updated.address,
        phone: updated.phone,
        email: updated.email,
      },
    });

    sendSuccess(res, {
      shopName: updated.shopName,
      address: updated.address,
      phone: updated.phone,
      email: updated.email,
      logoPath: updated.logoPath,
    });
  } catch (e) {
    console.error("[profile/restaurant]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post(
  "/logo",
  (req, res, next) => {
    if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
      return;
    }
    next();
  },
  upload.single("logo"),
  (req, res) => {
  try {
    if (!req.file) {
      sendError(res, 400, "NO_FILE", "Select an image file (JPEG, PNG, or WebP).");
      return;
    }

    const db = getDb();
    const current = db.select().from(outletConfig).limit(1).get();
    if (!current) {
      sendError(res, 404, "OUTLET_NOT_FOUND", "Outlet configuration is not available.");
      return;
    }

    const newPath = path.resolve(req.file.path);
    const oldPath = current.logoPath;

    if (oldPath && oldPath !== newPath) {
      try {
        const oldFull = resolveLogoPathSafe(oldPath);
        if (oldFull && fs.existsSync(oldFull)) {
          fs.unlinkSync(oldFull);
        }
      } catch {
        /* ignore */
      }
    }

    const now = new Date().toISOString();
    db.update(outletConfig)
      .set({ logoPath: newPath, updatedAt: now })
      .where(eq(outletConfig.id, current.id))
      .run();

    const updated = db.select().from(outletConfig).where(eq(outletConfig.id, current.id)).get();

    const uid = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(uid) ? uid : null,
      action: "OUTLET_CONFIG_UPDATED",
      entityType: "outlet_config",
      entityId: null,
      oldValue: { logoPath: oldPath },
      newValue: { logoPath: newPath },
    });

    sendSuccess(res, { logoPath: updated?.logoPath ?? newPath });
  } catch (e) {
    console.error("[profile/logo-upload]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
  }
);

router.delete("/logo", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  try {
    const db = getDb();
    const current = db.select().from(outletConfig).limit(1).get();
    if (!current) {
      sendError(res, 404, "OUTLET_NOT_FOUND", "Outlet configuration is not available.");
      return;
    }

    const oldPath = current.logoPath;
    if (oldPath) {
      const oldFull = resolveLogoPathSafe(oldPath);
      if (oldFull && fs.existsSync(oldFull)) {
        try {
          fs.unlinkSync(oldFull);
        } catch {
          /* ignore */
        }
      }
    }

    const now = new Date().toISOString();
    db.update(outletConfig).set({ logoPath: null, updatedAt: now }).where(eq(outletConfig.id, current.id)).run();

    const uid = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(uid) ? uid : null,
      action: "OUTLET_CONFIG_UPDATED",
      entityType: "outlet_config",
      entityId: null,
      oldValue: { logoPath: oldPath },
      newValue: { logoPath: null },
    });

    sendSuccess(res, { logoPath: null as string | null });
  } catch (e) {
    console.error("[profile/logo-delete]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

export const profileRouter = router;

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { app, safeStorage } from "electron";

const ENC_FILE = "jwt-secret.enc";

const secretFilePath = (): string => path.join(app.getPath("userData"), ENC_FILE);

export const getJwtSecret = (): string => {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("JWT secret storage is unavailable: safeStorage encryption is not available on this system.");
  }

  const fp = secretFilePath();
  if (fs.existsSync(fp)) {
    const encrypted = fs.readFileSync(fp);
    return safeStorage.decryptString(encrypted);
  }

  const secret = crypto.randomBytes(32).toString("hex");
  const encrypted = safeStorage.encryptString(secret);
  fs.writeFileSync(fp, encrypted);
  return secret;
};

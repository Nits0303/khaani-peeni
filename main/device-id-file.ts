import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const FILE_NAME = "khaani_peeni_device_id";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const getOrCreateDeviceIdOnDisk = (userDataDir: string): string => {
  const fp = path.join(userDataDir, FILE_NAME);
  try {
    const existing = fs.readFileSync(fp, "utf8").trim();
    if (UUID_RE.test(existing)) {
      return existing;
    }
  } catch {
    /* missing or unreadable */
  }
  const id = randomUUID();
  fs.writeFileSync(fp, id, "utf8");
  return id;
};

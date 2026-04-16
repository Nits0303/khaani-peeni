import path from "node:path";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./server/src/db/schema/index.ts",
  out: "./server/migrations",
  dialect: "sqlite",
  dbCredentials: {
    url: path.join(process.cwd(), "khaani-peeni.drizzle-kit.db"),
  },
});

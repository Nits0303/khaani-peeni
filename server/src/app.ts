import path from "node:path";
import express from "express";
import cors from "cors";
import { createProxyMiddleware } from "http-proxy-middleware";
import { apiRouter } from "./routes";

interface CreateExpressAppOptions {
  isDev: boolean;
  rendererDistPath: string;
}

export const createExpressApp = ({ isDev, rendererDistPath }: CreateExpressAppOptions) => {
  const app = express();

  app.use(cors({ origin: "*" }));
  app.use(express.json());
  app.use("/api", apiRouter);

  if (isDev) {
    app.use(
      "/",
      createProxyMiddleware({
        // Keep localhost here: Vite dev server may bind localhost/IPv6 and refuse raw 127.0.0.1.
        target: "http://localhost:5173",
        changeOrigin: true,
        ws: true,
        timeout: 180_000,
        proxyTimeout: 180_000,
      })
    );
  } else {
    app.use(express.static(rendererDistPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(rendererDistPath, "index.html"));
    });
  }

  return app;
};

import http from "node:http";
import type { Plugin } from "vite";
import { SERVER_PORT } from "./shared/src/constants";

const API_HOST = "127.0.0.1";

function probeEmbeddedApi(timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: API_HOST,
        port: SERVER_PORT,
        path: "/api/setup/status",
        method: "GET",
        timeout: timeoutMs,
        headers: { Connection: "close" },
      },
      (r) => {
        r.resume();
        resolve(true);
      }
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

const QUICK_PROBE_MS = 320;
const INITIAL_PROBE_MS = 800;

function send503(
  res: { statusCode: number; setHeader: (k: string, v: string) => void; end: (b: string) => void },
  code: string,
  message: string
): void {
  res.statusCode = 503;
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify({
      success: false,
      error: { code, message },
    })
  );
}

/**
 * In `npm run dev`, Vite starts before Electron opens port 3000. This middleware waits until
 * the embedded API answers, then forwards to the proxy.
 *
 * If we only checked once and then set a permanent "ready" flag, requests would still hit the
 * proxy after Electron exits (electronmon restart, crash) → ECONNREFUSED spam and generic
 * "failed to load" in the UI. We quick-probe before every `/api` hop; if the API was up and
 * then disappears, we return 503 JSON instead of proxying.
 */
export function waitForEmbeddedApiPlugin(): Plugin {
  /** True after we've successfully reached the API at least once (this dev session). */
  let apiWasReachable = false;

  return {
    name: "wait-for-embedded-api",
    enforce: "pre",
    configureServer(server) {
      const maxWaitMs = 120_000;
      const pollMs = 120;

      server.middlewares.use((req, res, next) => {
        void (async () => {
          try {
            const url = req.url ?? "";
            if (!url.startsWith("/api")) {
              next();
              return;
            }

            if (await probeEmbeddedApi(QUICK_PROBE_MS)) {
              apiWasReachable = true;
              next();
              return;
            }

            if (apiWasReachable) {
              apiWasReachable = false;
              send503(
                res,
                "API_UNAVAILABLE",
                `The API on port ${SERVER_PORT} stopped responding (Electron may have restarted or exited). Wait for the app window to reload, or save any file to let electronmon restart. Use the Electron window (http://127.0.0.1:${SERVER_PORT}) — not the Vite URL alone — for full-stack dev.`
              );
              return;
            }

            const deadline = Date.now() + maxWaitMs;
            let ready = false;
            while (Date.now() < deadline) {
              if (await probeEmbeddedApi(INITIAL_PROBE_MS)) {
                ready = true;
                apiWasReachable = true;
                break;
              }
              await new Promise((r) => setTimeout(r, pollMs));
            }

            if (!ready) {
              send503(
                res,
                "API_NOT_READY",
                `No API on port ${SERVER_PORT} yet. Run the full stack with npm run dev (Electron starts the server), or open http://127.0.0.1:${SERVER_PORT} instead of localhost:5173 alone.`
              );
              return;
            }

            next();
          } catch (err) {
            next(err as Error);
          }
        })();
      });
    },
  };
}

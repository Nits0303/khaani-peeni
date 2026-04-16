import path from "node:path";
import { createServer, type Server as HttpServer } from "node:http";
import type { Server as SocketIOServer } from "socket.io";
import { SERVER_HOST, SERVER_PORT } from "../shared/src/constants";
import { createExpressApp } from "../server/src/app";
import { initializeSocketServer } from "../server/src/socket";

interface StartEmbeddedServerOptions {
  isDev: boolean;
}

interface EmbeddedServer {
  httpServer: HttpServer;
  io: SocketIOServer;
}

let embeddedServer: EmbeddedServer | null = null;

export const startEmbeddedServer = async ({ isDev }: StartEmbeddedServerOptions): Promise<EmbeddedServer> => {
  if (embeddedServer) {
    return embeddedServer;
  }

  const rendererDistPath = path.resolve(__dirname, "../../dist");
  const app = createExpressApp({ isDev, rendererDistPath });
  const httpServer = createServer(app);
  const io = initializeSocketServer(httpServer);

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(SERVER_PORT, SERVER_HOST, () => {
      console.log(`[server] listening on http://${SERVER_HOST}:${SERVER_PORT}`);
      resolve();
    });
  });

  try {
    const { default: createBonjour } = await import("bonjour");
    if (typeof createBonjour === "function") {
      const instance = createBonjour();
      instance.publish({ name: "pos-local-server", type: "http", port: SERVER_PORT });
      console.log("[server] mDNS: advertising pos-local-server (HTTP)");
    }
  } catch (e) {
    console.warn("[server] mDNS advertise skipped:", e);
  }

  embeddedServer = { httpServer, io };
  return embeddedServer;
};

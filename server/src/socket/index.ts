import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { startConnectivityWatcher } from "../lib/connectivity-state";
import { processReconnectionSync, startSyncEventBackgroundJobs } from "../lib/sync-jobs";
import { setSocketServer } from "./io-instance";
import { startKotRetryScheduler } from "../lib/kot-retry";
import { attachSocketRegistry, setRegistryIo } from "./socket-registry";

export { emitToAll, emitToRole, emitToUser } from "./socket-registry";

export const initializeSocketServer = (httpServer: HttpServer): Server => {
  const io = new Server(httpServer, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"],
    },
  });

  setSocketServer(io);
  setRegistryIo(io);
  attachSocketRegistry(io);
  startKotRetryScheduler();
  startSyncEventBackgroundJobs();
  startConnectivityWatcher((from, to) => {
    if (from === "OFFLINE" && to === "ONLINE") {
      processReconnectionSync();
    }
  });

  return io;
};

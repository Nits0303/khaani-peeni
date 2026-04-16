import type { Server } from "socket.io";
import type { Socket } from "socket.io";
import jwt from "jsonwebtoken";
import type { JwtPayload } from "jsonwebtoken";
import { getDb } from "../db";
import { rolePermissions, users } from "../db/schema";
import { and, eq } from "drizzle-orm";
import { getJwtSecret } from "../auth/jwt-secret";

type SocketMeta = { userId: number; roleId: number; deviceId: string | null; connectedAtMs: number };
const socketMeta = new Map<string, SocketMeta>();
const userToSockets = new Map<number, Set<string>>();
const roleToSockets = new Map<number, Set<string>>();
const kitchenDisplaySockets = new Set<string>();

const addToIndex = (map: Map<number, Set<string>>, key: number, socketId: string): void => {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(socketId);
};

const removeFromIndex = (map: Map<number, Set<string>>, key: number, socketId: string): void => {
  const set = map.get(key);
  if (!set) {
    return;
  }
  set.delete(socketId);
  if (set.size === 0) {
    map.delete(key);
  }
};

const loadUserName = (userId: number): string => {
  try {
    const row = getDb().select({ name: users.name }).from(users).where(eq(users.id, userId)).get();
    return row?.name?.trim() || `User #${userId}`;
  } catch {
    return `User #${userId}`;
  }
};

const registerAuthenticatedSocket = (
  socketId: string,
  userId: number,
  roleId: number,
  deviceId: string | null
): void => {
  unregisterSocket(socketId);
  socketMeta.set(socketId, { userId, roleId, deviceId, connectedAtMs: Date.now() });
  addToIndex(userToSockets, userId, socketId);
  addToIndex(roleToSockets, roleId, socketId);
};

export const unregisterSocket = (socketId: string): void => {
  kitchenDisplaySockets.delete(socketId);
  const meta = socketMeta.get(socketId);
  if (!meta) {
    return;
  }
  removeFromIndex(userToSockets, meta.userId, socketId);
  removeFromIndex(roleToSockets, meta.roleId, socketId);
  socketMeta.delete(socketId);
};

export const registerKitchenDisplaySocket = (socketId: string): void => {
  kitchenDisplaySockets.add(socketId);
};

export const getKitchenDisplaySocketCount = (): number => kitchenDisplaySockets.size;

export const getConnectedClientCount = (): number => {
  const io = ioRef;
  if (!io) {
    return 0;
  }
  return io.engine.clientsCount;
};

export type ConnectedDeviceInfo = {
  socket_id: string;
  device_id_short: string;
  user_name: string;
  connected_at_ms: number;
};

export const getConnectedDevicesInfo = (): ConnectedDeviceInfo[] => {
  const out: ConnectedDeviceInfo[] = [];
  for (const [sid, meta] of socketMeta) {
    const d = meta.deviceId ?? "unknown";
    out.push({
      socket_id: sid,
      device_id_short: d.slice(0, 8),
      user_name: loadUserName(meta.userId),
      connected_at_ms: meta.connectedAtMs,
    });
  }
  return out;
};

export const attachSocketRegistry = (io: Server): void => {
  io.on("connection", (socket: Socket) => {
    console.log(`[socket.io] client connected: ${socket.id}`);

    socket.on("AUTHENTICATE", (payload: unknown) => {
      try {
        const p = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
        const token = typeof p.token === "string" ? p.token : "";
        const deviceRaw = typeof p.device_id === "string" ? p.device_id.trim() : "";
        const deviceId = /^[0-9a-f-]{36}$/i.test(deviceRaw) ? deviceRaw : null;
        if (!token) {
          return;
        }
        const secret = getJwtSecret();
        const decoded = jwt.verify(token, secret) as JwtPayload & { roleId?: number };
        const sub = typeof decoded.sub === "string" ? decoded.sub : String(decoded.sub ?? "");
        const userId = Number.parseInt(sub, 10);
        const roleId = decoded.roleId;
        if (!Number.isInteger(userId) || roleId === undefined || !Number.isInteger(roleId)) {
          return;
        }
        registerAuthenticatedSocket(socket.id, userId, roleId, deviceId);
      } catch {
        /* invalid token */
      }
    });

    socket.on("REGISTER_KITCHEN_DISPLAY", () => {
      registerKitchenDisplaySocket(socket.id);
    });

    socket.on("disconnect", () => {
      unregisterSocket(socket.id);
      console.log(`[socket.io] client disconnected: ${socket.id}`);
    });
  });
};

let ioRef: Server | null = null;

export const setRegistryIo = (io: Server): void => {
  ioRef = io;
};

export const emitToUser = (userId: number, eventName: string, payload: unknown): void => {
  const io = ioRef;
  if (!io) {
    return;
  }
  const set = userToSockets.get(userId);
  if (!set) {
    return;
  }
  for (const sid of set) {
    io.to(sid).emit(eventName, payload);
  }
};

export const emitToRole = (roleId: number, eventName: string, payload: unknown): void => {
  const io = ioRef;
  if (!io) {
    return;
  }
  const set = roleToSockets.get(roleId);
  if (!set) {
    return;
  }
  for (const sid of set) {
    io.to(sid).emit(eventName, payload);
  }
};

export const emitToAll = (eventName: string, payload: unknown): void => {
  const io = ioRef;
  if (!io) {
    return;
  }
  io.emit(eventName, payload);
};

/** Sprint 18 — CONFLICT_DETECTED and similar admin-only signals (CAN_CONFIGURE_SETTINGS roles). */
export const emitToRolesWithPermission = (permission: string, eventName: string, payload: unknown): void => {
  const db = getDb();
  const rows = db
    .select({ roleId: rolePermissions.roleId })
    .from(rolePermissions)
    .where(and(eq(rolePermissions.permission, permission), eq(rolePermissions.granted, 1)))
    .all();
  const seen = new Set<number>();
  for (const r of rows) {
    if (seen.has(r.roleId)) {
      continue;
    }
    seen.add(r.roleId);
    emitToRole(r.roleId, eventName, payload);
  }
};

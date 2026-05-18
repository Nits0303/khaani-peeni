import type { Server } from "socket.io";
import type { Socket } from "socket.io";
import jwt from "jsonwebtoken";
import type { JwtPayload } from "jsonwebtoken";
import { getDb } from "../db";
import { rolePermissions, users } from "../db/schema";
import { and, eq } from "drizzle-orm";
import { getJwtSecret } from "../auth/jwt-secret";
import { FILTERED_SOCKET_EVENTS } from "../lib/notification-types";
import { isSocketEventEnabledForRole } from "../lib/notification-preferences-cache";

type SocketMeta = {
  userId: number;
  roleId: number;
  branchId: string | null;
  deviceId: string | null;
  connectedAtMs: number;
};
const socketMeta = new Map<string, SocketMeta>();
const userToSockets = new Map<number, Set<string>>();
const roleToSockets = new Map<number, Set<string>>();
const branchToSockets = new Map<string, Set<string>>();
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
  branchId: string | null,
  deviceId: string | null
): void => {
  /** Re-auth must not drop kitchen registration (REGISTER can run before AUTH on the same socket). */
  const preserveKitchenDisplay = kitchenDisplaySockets.has(socketId);
  unregisterSocket(socketId);
  socketMeta.set(socketId, { userId, roleId, branchId, deviceId, connectedAtMs: Date.now() });
  addToIndex(userToSockets, userId, socketId);
  addToIndex(roleToSockets, roleId, socketId);
  if (branchId) {
    let set = branchToSockets.get(branchId);
    if (!set) {
      set = new Set();
      branchToSockets.set(branchId, set);
    }
    set.add(socketId);
  }
  if (preserveKitchenDisplay) {
    kitchenDisplaySockets.add(socketId);
  }
};

export const unregisterSocket = (socketId: string): void => {
  kitchenDisplaySockets.delete(socketId);
  const meta = socketMeta.get(socketId);
  if (!meta) {
    return;
  }
  removeFromIndex(userToSockets, meta.userId, socketId);
  removeFromIndex(roleToSockets, meta.roleId, socketId);
  if (meta.branchId) {
    const set = branchToSockets.get(meta.branchId);
    if (set) {
      set.delete(socketId);
      if (set.size === 0) {
        branchToSockets.delete(meta.branchId);
      }
    }
  }
  socketMeta.delete(socketId);
};

export const registerKitchenDisplaySocket = (socketId: string): void => {
  kitchenDisplaySockets.add(socketId);
};

export const getKitchenDisplaySocketCount = (): number => kitchenDisplaySockets.size;

/**
 * Kitchen may receive `KOT_SENT` via broadcast without a reliable REGISTER count (timing, multi-tab).
 * If at least one other socket is connected, treat delivery as acknowledged — avoids spurious
 * "kitchen unreachable" when the pass actually received the ticket.
 */
export const isKotDeliveryLikelyOk = (): boolean =>
  getKitchenDisplaySocketCount() > 0 || getConnectedClientCount() > 1;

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
        const decoded = jwt.verify(token, secret) as JwtPayload & { roleId?: number; branchId?: string | null };
        const sub = typeof decoded.sub === "string" ? decoded.sub : String(decoded.sub ?? "");
        const userId = Number.parseInt(sub, 10);
        const roleId = decoded.roleId;
        if (!Number.isInteger(userId) || roleId === undefined || !Number.isInteger(roleId)) {
          return;
        }
        registerAuthenticatedSocket(
          socket.id,
          userId,
          roleId,
          typeof decoded.branchId === "string" ? decoded.branchId : null,
          deviceId
        );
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
    if (FILTERED_SOCKET_EVENTS.has(eventName)) {
      const meta = socketMeta.get(sid);
      if (!meta?.branchId || !isSocketEventEnabledForRole(meta.branchId, meta.roleId, eventName)) {
        continue;
      }
    }
    io.to(sid).emit(eventName, payload);
  }
};

export const emitToRole = (
  roleId: number,
  eventName: string,
  payload: unknown,
  branchId?: string | null
): void => {
  const io = ioRef;
  if (!io) {
    return;
  }
  const set = roleToSockets.get(roleId);
  if (!set) {
    return;
  }
  for (const sid of set) {
    if (branchId) {
      const meta = socketMeta.get(sid);
      if (!meta || meta.branchId !== branchId) {
        continue;
      }
    }
    if (FILTERED_SOCKET_EVENTS.has(eventName)) {
      const meta = socketMeta.get(sid);
      if (!meta?.branchId || !isSocketEventEnabledForRole(meta.branchId, meta.roleId, eventName)) {
        continue;
      }
    }
    io.to(sid).emit(eventName, payload);
  }
};

export const emitToBranch = (branchId: string, eventName: string, payload: unknown): void => {
  const io = ioRef;
  if (!io) {
    return;
  }
  const set = branchToSockets.get(branchId);
  if (!set) {
    return;
  }
  const filter = FILTERED_SOCKET_EVENTS.has(eventName);
  for (const sid of set) {
    if (filter) {
      const meta = socketMeta.get(sid);
      if (!meta || !isSocketEventEnabledForRole(branchId, meta.roleId, eventName)) {
        continue;
      }
    }
    io.to(sid).emit(eventName, payload);
  }
};

export const emitToAll = (eventName: string, payload: unknown): void => {
  const io = ioRef;
  if (!io) {
    return;
  }
  if (!FILTERED_SOCKET_EVENTS.has(eventName)) {
    io.emit(eventName, payload);
    return;
  }
  for (const [sid, meta] of socketMeta) {
    if (!meta.branchId) {
      continue;
    }
    if (isSocketEventEnabledForRole(meta.branchId, meta.roleId, eventName)) {
      io.to(sid).emit(eventName, payload);
    }
  }
};

/** Sprint 18 — CONFLICT_DETECTED and similar admin-only signals (CAN_CONFIGURE_SETTINGS roles). */
export const emitToRolesWithPermission = (
  permission: string,
  eventName: string,
  payload: unknown,
  branchId?: string | null
): void => {
  const db = getDb();
  const rows = db
    .select({ roleId: rolePermissions.roleId })
    .from(rolePermissions)
    .where(
      and(
        eq(rolePermissions.permission, permission),
        eq(rolePermissions.granted, 1),
        branchId ? eq(rolePermissions.branchId, branchId) : undefined
      )
    )
    .all();
  const seen = new Set<number>();
  for (const r of rows) {
    if (seen.has(r.roleId)) {
      continue;
    }
    seen.add(r.roleId);
    if (
      branchId &&
      FILTERED_SOCKET_EVENTS.has(eventName) &&
      !isSocketEventEnabledForRole(branchId, r.roleId, eventName)
    ) {
      continue;
    }
    emitToRole(r.roleId, eventName, payload, branchId);
  }
};

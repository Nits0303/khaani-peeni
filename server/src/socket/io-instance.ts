import type { Server } from "socket.io";

let ioRef: Server | null = null;

export const setSocketServer = (io: Server): void => {
  ioRef = io;
};

export const getSocketServer = (): Server | null => ioRef;

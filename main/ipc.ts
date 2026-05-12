import os from "node:os";

export const IPC_CHANNELS = {
  getLocalIp: "system:get-local-ip",
  openInvoiceHtml: "invoice:open-html",
  getOrCreateDeviceId: "device:get-or-create-id",
  saveFile: "file:save",
  printHtmlToPdf: "pdf:print-html",
} as const;

export const getLocalIpAddress = (): string => {
  const interfaces = os.networkInterfaces();
  for (const networkEntries of Object.values(interfaces)) {
    for (const net of networkEntries ?? []) {
      if (net.family === "IPv4" && !net.internal) {
        return net.address;
      }
    }
  }
  return "127.0.0.1";
};

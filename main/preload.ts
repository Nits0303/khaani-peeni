import { contextBridge, ipcRenderer } from "electron";
import { IPC_CHANNELS } from "./ipc";

contextBridge.exposeInMainWorld("electronAPI", {
  getLocalIpAddress: () => ipcRenderer.invoke(IPC_CHANNELS.getLocalIp),
  getOrCreateDeviceId: () => ipcRenderer.invoke(IPC_CHANNELS.getOrCreateDeviceId),
  openInvoiceHtml: (html: string) => ipcRenderer.invoke(IPC_CHANNELS.openInvoiceHtml, html),
});

declare global {
  interface Window {
    electronAPI: {
      getLocalIpAddress: () => Promise<string>;
      getOrCreateDeviceId: () => Promise<string>;
      openInvoiceHtml: (html: string) => Promise<void>;
    };
  }
}

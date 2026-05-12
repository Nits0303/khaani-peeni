import { contextBridge, ipcRenderer } from "electron";
import { IPC_CHANNELS } from "./ipc";

export interface SaveFileRequest {
  filename: string;
  content: string | Uint8Array | number[];
  mimeType: string;
}

export interface PrintHtmlToPdfRequest {
  filename: string;
  html: string;
  landscape?: boolean;
  pageSize?: "A4" | "A5" | "Letter";
}

export interface SaveFileResult {
  success: boolean;
  filePath?: string;
}

contextBridge.exposeInMainWorld("electronAPI", {
  getLocalIpAddress: () => ipcRenderer.invoke(IPC_CHANNELS.getLocalIp),
  getOrCreateDeviceId: () => ipcRenderer.invoke(IPC_CHANNELS.getOrCreateDeviceId),
  openInvoiceHtml: (html: string) => ipcRenderer.invoke(IPC_CHANNELS.openInvoiceHtml, html),
  saveFile: (args: SaveFileRequest) => ipcRenderer.invoke(IPC_CHANNELS.saveFile, args),
  printHtmlToPDF: (args: PrintHtmlToPdfRequest) => ipcRenderer.invoke(IPC_CHANNELS.printHtmlToPdf, args),
});

declare global {
  interface Window {
    electronAPI: {
      getLocalIpAddress: () => Promise<string>;
      getOrCreateDeviceId: () => Promise<string>;
      openInvoiceHtml: (html: string) => Promise<void>;
      saveFile: (args: SaveFileRequest) => Promise<SaveFileResult>;
      printHtmlToPDF: (args: PrintHtmlToPdfRequest) => Promise<SaveFileResult>;
    };
  }
}

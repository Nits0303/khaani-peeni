import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("kpInvoicePrint", {
  print: (): void => {
    ipcRenderer.send("invoice-print:do-print");
  },
  close: (): void => {
    ipcRenderer.send("invoice-print:close");
  },
});

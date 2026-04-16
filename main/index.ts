import path from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { is } from "@electron-toolkit/utils";
import { SERVER_PORT } from "../shared/src/constants";
import { getOrCreateDeviceIdOnDisk } from "./device-id-file";
import { IPC_CHANNELS, getLocalIpAddress } from "./ipc";

const registerInvoicePrintIpc = (): void => {
  ipcMain.removeHandler(IPC_CHANNELS.openInvoiceHtml);
  ipcMain.removeAllListeners("invoice-print:do-print");
  ipcMain.removeAllListeners("invoice-print:close");
  ipcMain.on("invoice-print:do-print", (event) => {
    const w = BrowserWindow.fromWebContents(event.sender);
    w?.webContents.print({}, () => {});
  });
  ipcMain.on("invoice-print:close", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.handle(IPC_CHANNELS.openInvoiceHtml, async (_evt, html: unknown): Promise<void> => {
    if (typeof html !== "string" || !html.trim()) {
      return;
    }
    const win = new BrowserWindow({
      width: 420,
      height: 820,
      title: "Invoice",
      backgroundColor: "#e8e8e8",
      webPreferences: {
        preload: path.join(__dirname, "invoice-print-preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });
};
import { startEmbeddedServer } from "./server";
import { initializeDatabase } from "../server/src/db";

/** Dev + prod: load UI from the embedded server so `/api` is same-origin (avoids Vite→3000 proxy races). */
const rendererEntryUrl = `http://127.0.0.1:${SERVER_PORT}`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const loadUrlWithRetry = async (
  mainWindow: BrowserWindow,
  url: string,
  attempts = 20,
  delayMs = 250
): Promise<void> => {
  let lastError: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      await mainWindow.loadURL(url);
      return;
    } catch (error) {
      lastError = error;
      await sleep(delayMs);
    }
  }
  throw lastError;
};

const createMainWindow = async (): Promise<void> => {
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1280,
    minHeight: 800,
    backgroundColor: "#302E30",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  try {
    await loadUrlWithRetry(mainWindow, rendererEntryUrl);
    if (is.dev) {
      mainWindow.webContents.openDevTools({ mode: "detach" });
    }
  } catch (error) {
    console.error("[window] failed to load UI after retries:", error);
  }
};

app.whenReady().then(async () => {
  try {
    initializeDatabase(app.getPath("userData"));
  } catch (error) {
    console.error("[db] initialization failed:", error);
    const msg = error instanceof Error ? error.message : String(error ?? "");
    if (msg.includes("NODE_MODULE_VERSION") || msg.includes("ERR_DLOPEN_FAILED")) {
      console.info('[db] Fix: from the project root run "npm run rebuild:native", then restart the app.');
    } else if (msg.includes("more than one statement")) {
      console.info("[db] Fix: check latest SQL migration files for one statement per migration.");
    } else {
      console.info("[db] Fix: check migrations and native dependency state, then restart the app.");
    }
  }
  await startEmbeddedServer({ isDev: is.dev });

  ipcMain.handle(IPC_CHANNELS.getLocalIp, async () => getLocalIpAddress());
  ipcMain.handle(IPC_CHANNELS.getOrCreateDeviceId, async () => getOrCreateDeviceIdOnDisk(app.getPath("userData")));
  registerInvoicePrintIpc();

  await createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

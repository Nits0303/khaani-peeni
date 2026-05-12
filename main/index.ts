import path from "node:path";
import fs from "node:fs";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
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

interface SaveFileArgs {
  filename?: unknown;
  content?: unknown;
  mimeType?: unknown;
}

interface PrintHtmlToPdfArgs {
  filename?: unknown;
  html?: unknown;
  landscape?: unknown;
  pageSize?: unknown;
}

const sanitizeFilename = (raw: string, fallback: string): string => {
  const cleaned = raw.replace(/[\\/:*?"<>|]+/g, "_").trim();
  return cleaned.length > 0 ? cleaned : fallback;
};

const registerExportIpc = (): void => {
  ipcMain.removeHandler(IPC_CHANNELS.saveFile);
  ipcMain.removeHandler(IPC_CHANNELS.printHtmlToPdf);

  ipcMain.handle(
    IPC_CHANNELS.saveFile,
    async (event, rawArgs: SaveFileArgs): Promise<{ success: boolean; filePath?: string }> => {
      const args = rawArgs ?? {};
      const filenameInput = typeof args.filename === "string" ? args.filename : "";
      const mimeType = typeof args.mimeType === "string" ? args.mimeType : "application/octet-stream";
      const isCsv = mimeType === "text/csv" || /\.csv$/i.test(filenameInput);
      const isPdf = mimeType === "application/pdf" || /\.pdf$/i.test(filenameInput);
      const fallbackName = isCsv ? "export.csv" : isPdf ? "export.pdf" : "export.bin";
      const safeName = sanitizeFilename(filenameInput, fallbackName);

      const parentWindow = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const filters = isCsv
        ? [{ name: "CSV Files", extensions: ["csv"] }]
        : isPdf
          ? [{ name: "PDF Files", extensions: ["pdf"] }]
          : [{ name: "All Files", extensions: ["*"] }];

      const dialogResult = parentWindow
        ? await dialog.showSaveDialog(parentWindow, {
            defaultPath: path.join(app.getPath("downloads"), safeName),
            filters,
          })
        : await dialog.showSaveDialog({
            defaultPath: path.join(app.getPath("downloads"), safeName),
            filters,
          });

      if (dialogResult.canceled || !dialogResult.filePath) {
        return { success: false };
      }

      try {
        const { content } = args;
        if (typeof content === "string") {
          fs.writeFileSync(dialogResult.filePath, content, "utf-8");
        } else if (content instanceof Uint8Array) {
          fs.writeFileSync(dialogResult.filePath, Buffer.from(content));
        } else if (Array.isArray(content)) {
          fs.writeFileSync(dialogResult.filePath, Buffer.from(content as number[]));
        } else {
          return { success: false };
        }
        return { success: true, filePath: dialogResult.filePath };
      } catch (error) {
        console.error("[ipc:save-file] write failed", error);
        return { success: false };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.printHtmlToPdf,
    async (event, rawArgs: PrintHtmlToPdfArgs): Promise<{ success: boolean; filePath?: string }> => {
      const args = rawArgs ?? {};
      const html = typeof args.html === "string" ? args.html : "";
      if (!html.trim()) {
        return { success: false };
      }
      const filenameInput = typeof args.filename === "string" ? args.filename : "";
      const safeName = sanitizeFilename(filenameInput, "report.pdf");
      const landscape = args.landscape === true;
      const pageSize =
        args.pageSize === "A5" || args.pageSize === "Letter" || args.pageSize === "A4"
          ? (args.pageSize as "A4" | "A5" | "Letter")
          : "A4";
      const parentWindow = BrowserWindow.fromWebContents(event.sender) ?? undefined;

      const printWindow = new BrowserWindow({
        show: false,
        width: 1024,
        height: 1400,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
        },
      });

      try {
        const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
        await printWindow.loadURL(dataUrl);
        await new Promise((r) => setTimeout(r, 120));
        const pdfBuffer = await printWindow.webContents.printToPDF({
          printBackground: true,
          pageSize,
          landscape,
          margins: { marginType: "default" },
        });

        const dialogResult = parentWindow
          ? await dialog.showSaveDialog(parentWindow, {
              defaultPath: path.join(app.getPath("downloads"), safeName),
              filters: [{ name: "PDF Files", extensions: ["pdf"] }],
            })
          : await dialog.showSaveDialog({
              defaultPath: path.join(app.getPath("downloads"), safeName),
              filters: [{ name: "PDF Files", extensions: ["pdf"] }],
            });

        if (dialogResult.canceled || !dialogResult.filePath) {
          return { success: false };
        }
        fs.writeFileSync(dialogResult.filePath, pdfBuffer);
        return { success: true, filePath: dialogResult.filePath };
      } catch (error) {
        console.error("[ipc:print-html-to-pdf] failed", error);
        return { success: false };
      } finally {
        try {
          printWindow.close();
        } catch {
          // window already gone — ignore.
        }
      }
    }
  );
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
  registerExportIpc();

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

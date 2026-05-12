export {};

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

declare global {
  interface Window {
    electronAPI?: {
      getLocalIpAddress: () => Promise<string>;
      getOrCreateDeviceId?: () => Promise<string>;
      openInvoiceHtml?: (html: string) => Promise<void>;
      saveFile?: (args: SaveFileRequest) => Promise<SaveFileResult>;
      printHtmlToPDF?: (args: PrintHtmlToPdfRequest) => Promise<SaveFileResult>;
    };
  }
}

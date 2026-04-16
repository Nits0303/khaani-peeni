export {};

declare global {
  interface Window {
    electronAPI?: {
      getLocalIpAddress: () => Promise<string>;
      getOrCreateDeviceId?: () => Promise<string>;
      openInvoiceHtml?: (html: string) => Promise<void>;
    };
  }
}

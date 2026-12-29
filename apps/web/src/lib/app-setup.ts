/** How the page shows an authenticator app's setup: a QR code, or the key to type. */
export interface AppSetup {
  qr: { size: number; path: string };
  key: string;
}

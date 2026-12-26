import type { BrowserContext } from '@playwright/test';

/** Playwright's own scripts use this one on the page, so only the app's scripts lose it. */
const playwrightNeeds = 'Element.prototype.checkVisibility';

/**
 * What the oldest browser we support, Safari on iOS 16.4 (ADR-0011 §2), doesn't have, though the
 * Chromium the tests run in does: each with the first version of Safari on iOS that has it, by MDN's
 * browser compatibility data. It holds what our code or a library could reach for without anyone
 * noticing. What a page uses only where the browser has it, and a test is about, stays: view
 * transitions (18), and sharing and notifications.
 *
 * It takes functions away, no more: CSS, and how an older browser behaves, need that browser.
 */
export const newerThanOldest = {
  Temporal: '27.3',
  [playwrightNeeds]: '17.4',
  // Passkeys work without these, by our own conversion (`webauthn-json.ts`).
  'PublicKeyCredential.parseCreationOptionsFromJSON': '18.4',
  'PublicKeyCredential.parseRequestOptionsFromJSON': '18.4',
  'PublicKeyCredential.prototype.toJSON': '18.4',
  'HTMLElement.prototype.showPopover': '17',
  'HTMLElement.prototype.hidePopover': '17',
  'HTMLElement.prototype.togglePopover': '17',
  'HTMLDialogElement.prototype.requestClose': '18.4',
  'URL.canParse': '17',
  'URL.parse': '18',
  'AbortSignal.any': '17.4',
  'Response.json': '17',
  requestIdleCallback: 'none yet',
  scheduler: 'none yet',
  navigation: '26.2',
  cookieStore: '18.4',
  'Promise.withResolvers': '17.4',
  'Promise.try': '18.2',
  'Object.groupBy': '17.4',
  'Map.groupBy': '17.4',
  'Map.prototype.getOrInsert': '26.2',
  'Map.prototype.getOrInsertComputed': '26.2',
  'Set.prototype.union': '17',
  'Set.prototype.intersection': '17',
  'Set.prototype.difference': '17',
  'Set.prototype.symmetricDifference': '17',
  'Set.prototype.isSubsetOf': '17',
  'Set.prototype.isSupersetOf': '17',
  'Set.prototype.isDisjointFrom': '17',
  'Iterator.prototype.map': '18.4',
  'Iterator.prototype.filter': '18.4',
  'Iterator.prototype.take': '18.4',
  'Iterator.prototype.drop': '18.4',
  'Iterator.prototype.flatMap': '18.4',
  'Iterator.prototype.reduce': '18.4',
  'Iterator.prototype.toArray': '18.4',
  'Iterator.prototype.forEach': '18.4',
  'Iterator.prototype.some': '18.4',
  'Iterator.prototype.every': '18.4',
  'Iterator.prototype.find': '18.4',
  // Last of its kind, as the ones above are found through it.
  Iterator: '18.4',
  'RegExp.escape': '18.2',
  'Error.isError': '18.4',
  'Uint8Array.fromBase64': '18.2',
  'Uint8Array.fromHex': '18.2',
  'Uint8Array.prototype.toBase64': '18.2',
  'Uint8Array.prototype.toHex': '18.2',
} as const;

/**
 * Takes `newerThanOldest` away from every page of `context`, before the page's own scripts run, so
 * whatever a test does fails here as it would on such a phone. A page's service worker keeps it all:
 * Playwright's scripts don't reach one.
 */
export async function likeOldestBrowser(context: BrowserContext) {
  await context.addInitScript(
    ({ paths, kept }) => {
      for (const path of paths) {
        const names = path.split('.');
        const last = names.pop() ?? '';
        let holder: unknown = globalThis;
        for (const name of names) holder = (holder as Record<string, unknown> | undefined)?.[name];
        if (!holder) continue;
        if (path === kept) {
          const own = (holder as Record<string, unknown>)[last];
          Object.defineProperty(holder, last, {
            configurable: true,
            get: () => (new Error().stack?.includes('/_app/') ? undefined : own),
          });
        } else {
          Reflect.deleteProperty(holder, last);
        }
      }
    },
    { paths: Object.keys(newerThanOldest), kept: playwrightNeeds },
  );
}

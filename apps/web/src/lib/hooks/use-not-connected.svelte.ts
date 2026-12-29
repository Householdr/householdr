import { onMount } from 'svelte';
import { registerServiceWorker } from '#lib/register-service-worker.js';

/**
 * Has our service worker keep the page for when there is no connection (ADR-0019 §7, clarification).
 * It asks for nothing: push stays off until someone turns it on. Not on the dev server, where the
 * worker would stay for whatever runs on that port next.
 */
export function useNotConnected() {
  onMount(() => {
    if (import.meta.env.DEV || !('serviceWorker' in navigator)) return;
    // Without it, as when the browser refuses, a page that can't be reached shows the browser's own.
    registerServiceWorker().catch(() => undefined);
  });
}

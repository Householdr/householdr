import { version } from '$app/env';
import { routes } from '$app/manifest';
import { keptFiles, keptFor } from '#lib/not-connected.js';
import { pushMessageOf } from '#lib/push-message.js';

// Our own service worker, which every page registers. It shows each push and, when tapped, opens its
// page (ADR-0014 §7, clarification); push itself stays off until someone turns it on. And when a page
// can't be opened as there is no connection, it shows one that says so (ADR-0019 §7, clarification).

const worker = self as unknown as ServiceWorkerGlobalScope;

/** The language of the page that registered it; a worker from before it was named has English. */
const language = new URL(worker.location.href).searchParams.get('language') ?? 'en';
/** All that is kept, anew for each release: the page's own files, nothing of anyone's. */
const kept = `not-connected-${version}-${language}`;
const keptFileFor = keptFor(routes, language);

worker.addEventListener('install', (event) => {
  // The files themselves, from the server: not an older copy, nor a page they would redirect to.
  const files = keptFiles(language).map(
    (file) => new Request(file, { cache: 'reload', redirect: 'error' }),
  );
  event.waitUntil(caches.open(kept).then((cache) => cache.addAll(files)));
  // It waits until no page uses the one before it, as browsers do by themselves: taking over sooner
  // (`skipWaiting`) stops that one, and cuts off a page that is on its way through it.
});

worker.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(names.filter((name) => name !== kept).map((name) => caches.delete(name))),
      ),
  );
});

worker.addEventListener('fetch', (event) => {
  const file = keptFileFor(event.request);
  if (!file) return;
  // Whatever the server answers goes through as it is, errors too.
  event.respondWith(
    fetch(event.request).catch(
      async () => (await caches.match(file, { cacheName: kept })) ?? Response.error(),
    ),
  );
});

worker.addEventListener('push', (event) => {
  let data: unknown;
  try {
    data = event.data?.json();
  } catch {
    // Not a message of ours; there is nothing to show.
    return;
  }
  const message = pushMessageOf(data);
  if (!message) return;
  event.waitUntil(
    worker.registration.showNotification(message.title, {
      body: message.body,
      data: message,
    }),
  );
});

worker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const message = pushMessageOf(event.notification.data);
  const url = new URL(message?.path ?? '/', worker.location.origin);
  event.waitUntil(worker.clients.openWindow(url.href));
});

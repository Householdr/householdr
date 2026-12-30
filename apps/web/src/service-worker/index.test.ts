import { expect, it, vi } from 'vitest';

// What the service worker keeps as it is installed (ADR-0019 §7, clarification). The rest of it is
// tested in the browser (`not-connected.e2e.ts`, `push.e2e.ts`).

vi.mock('$app/env', () => ({ version: 'v1' }));
vi.mock('$app/manifest', () => ({ routes: [] }));

it('keeps the files themselves: never an older copy, nor where they would redirect to', async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const addAll = vi.fn();
  vi.stubGlobal('self', {
    location: { href: 'https://app.example/service-worker.js?language=nl' },
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
  });
  vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue({ addAll }) });
  // Node's own takes no address without an origin.
  vi.stubGlobal(
    'Request',
    vi.fn(function (url: string, options: RequestInit) {
      return { url, ...options };
    }),
  );
  await import('./index');
  const waitUntil = vi.fn();
  listeners.get('install')?.({ waitUntil });
  await waitUntil.mock.calls[0]?.[0];
  expect(addAll).toHaveBeenCalledWith([
    { url: '/not-connected.nl.html', cache: 'reload', redirect: 'error' },
    { url: '/error.css', cache: 'reload', redirect: 'error' },
    { url: '/not-connected.js', cache: 'reload', redirect: 'error' },
    { url: '/logo.svg', cache: 'reload', redirect: 'error' },
  ]);
});

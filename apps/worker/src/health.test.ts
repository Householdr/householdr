import { afterEach, describe, expect, it } from 'vitest';
import { serveHealth } from './health';

// The worker's health endpoint, for its container's health check (ADR-0008 §13).

let health: Awaited<ReturnType<typeof serveHealth>> | undefined;
afterEach(async () => {
  await health?.close();
  health = undefined;
});

const at = (path: string) => `http://127.0.0.1:${String(health?.port)}${path}`;

describe('serveHealth', () => {
  it('answers ok at /health', async () => {
    health = await serveHealth(0);
    const response = await fetch(at('/health'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  });

  it('answers a HEAD request at /health too, without a body', async () => {
    health = await serveHealth(0);
    const response = await fetch(at('/health'), { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });

  it('serves nothing else', async () => {
    health = await serveHealth(0);
    expect((await fetch(at('/'))).status).toBe(404);
    expect((await fetch(at('/health'), { method: 'POST' })).status).toBe(404);
  });

  it('stops answering once closed, so a stopping worker is no longer healthy', async () => {
    health = await serveHealth(0);
    const url = at('/health');
    await health.close();
    health = undefined;
    await expect(fetch(url)).rejects.toThrow();
  });

  it('can be closed twice, as a SIGINT and a SIGTERM both stop the worker', async () => {
    health = await serveHealth(0);
    const { close } = health;
    health = undefined;
    await expect(Promise.all([close(), close()])).resolves.toEqual([undefined, undefined]);
    await expect(close()).resolves.toBeUndefined();
  });
});

import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Answers `GET /health` with `ok` on `port` (0 for any free one) until closed: the worker's health
 * endpoint, for its container's health check (ADR-0008 §13). Like the web app's, it says the
 * process runs; it doesn't check the database, so a database outage doesn't restart every worker.
 */
export async function serveHealth(port: number) {
  const server = createServer((request, response) => {
    const health = request.method === 'GET' && request.url === '/health';
    response.writeHead(health ? 200 : 404, { 'content-type': 'text/plain' });
    response.end(health ? 'ok' : 'Not found');
  });
  server.listen(port);
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}

import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FlagKey } from '@householdr/application';

/**
 * A Flipt of our own for the worker, which has no cookie to force flags with as the test server has
 * (ADR-0015 §10): `on` are on, and every other flag keeps its registry default (§4). Returns its
 * address, and what stops it.
 */
export async function flagServer(on: FlagKey[]) {
  const snapshot = JSON.stringify({
    namespace: { key: 'default' },
    flags: on.map((key) => ({
      key,
      name: key,
      type: 'BOOLEAN_FLAG_TYPE',
      enabled: true,
      rules: [],
      rollouts: [],
    })),
  });
  const server = createServer((request, response) => {
    // Its client reads the flags once, and keeps a stream open for changes, of which there are none.
    if (request.url?.endsWith('/stream')) {
      response.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(snapshot);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
